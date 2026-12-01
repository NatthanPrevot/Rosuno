// DEV-001 disposable PostgreSQL proof: release 6, pass 17c1 (the owner's
// adopted decision DEC-20261201-MFA-ACTIVATION of 2026-12-01: attorney
// two-step authentication is a marketplace-activation and privileged-access
// requirement, not an application-entry requirement; and the owner's
// directive of 2026-12-01: configurable licence types and insurance types):
// migrations 20261213010000_dev_001_attorney_mfa_activation (the write-once
// enrolment marker, single-factor assurance only for a never-enrolled
// account's own application and account preparation, listing and requests
// only with a recorded second factor) and
// 20261213020000_dev_001_credential_type_options (the staff-configured
// option lists). Explicitly invoked only:
//
//   node apps/web/tests/dev-001-release6-mfa-db-proof.mjs
//
// Deliberately not a *.test.mjs file, so no application test run, p0:test,
// or CI job starts it. It uses Node built-ins and the system-installed
// PostgreSQL 16 initdb, pg_ctl, and psql binaries; no network.
//
// It creates a new mode-0700 temporary directory, initializes a new cluster
// owned by an unprivileged account (never root), and starts it with TCP
// disabled and a private Unix-domain socket (port 54434). The roles anon,
// authenticated, and service_role (BYPASSRLS), the synthetic auth schema
// (auth.users, an auth.uid() that reads request.jwt.claim.sub, and an
// auth.mfa_factors shaped as the identity provider's own: factor type and
// status enums, user, status, timestamps), the hosted platform's default
// privileges, and a no-op public.rls_auto_enable() are synthetic objects of
// this cluster only. Every migration is applied unmodified, in order, each in
// one transaction, to four databases: the main one (every migration; its
// environment is recorded as development), a base one that stops before
// these two migrations, an inventory one migrated exactly through them, and a
// backfill one migrated to the base, given synthetic accounts, and then
// migrated through the enrolment migration. Both migrations are pinned by
// SHA-256.
//
// Every account, profile, licence, factor, availability rule, offer, Intake,
// Referral and option is synthetic test data created by the owner role in
// this disposable cluster. Request sessions are modelled as PostgREST sets
// them from a verified JWT (aal1 unless a check says aal2).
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
const PORT = 54434;
const DB = "rosuno_dev001_release6_mfa_proof";
const BASE_DB = "rosuno_dev001_release6_mfa_proof_base";
const INVENTORY_DB = "rosuno_dev001_release6_mfa_proof_inventory";
const BACKFILL_DB = "rosuno_dev001_release6_mfa_proof_backfill";
const REPOSITORY_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../..",
);
const MIGRATIONS = path.join(REPOSITORY_ROOT, "supabase/migrations");
const PREVIOUS_MIGRATION = "20261212010000_dev_001_public_booking_starts.sql";
const MFA_MIGRATION = "20261213010000_dev_001_attorney_mfa_activation.sql";
const OPTIONS_MIGRATION = "20261213020000_dev_001_credential_type_options.sql";
const PINNED = Object.freeze({
  [MFA_MIGRATION]: {
    sha256: "a265be6460f4a23534058de14c31da526e5708604085107d5195ff462e7e7a7e",
    sequence: 109,
  },
  [OPTIONS_MIGRATION]: {
    sha256: "c7cf55d7cce5db6cdb050e5d0b9ebbf926f10b1a5c367a59068d14554e38fe70",
    sequence: 110,
  },
});
const PROGRAM_WORK_ITEM = "WI-P2-DEV-001-ENGINEERING-PROGRAM";
const PROGRAM_DECISION = "DEC-20261125-DEV-001-ENGINEERING-PROGRAM";
const MFA_DECISION = "DEC-20261201-MFA-ACTIVATION";
const LOG_PREFIX = "dev-001-release6-mfa-proof";

const report = {
  proof:
    "DEV-001 release 6 attorney two-step authentication and credential options, disposable local PostgreSQL proof",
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

// The owner's statement, expected to fail: its SQLSTATE.
function ownerError(script, db = DB) {
  const result = psql(script, db);
  assert.notEqual(result.status, 0, `expected a failure: ${script}`);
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

// The session lines of one request: a role, a JWT subject and the JWT claims.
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

const fixtureFor = (db) => `
create database ${db} template template0 encoding 'UTF8' locale 'C';
\\connect ${db}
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
    path.join(os.tmpdir(), "rosuno-dev-001-release6-mfa-db-proof-"),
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
    .filter((f) => f.endsWith(".sql"))
    .sort();
}

// Applies the files in order, each in one transaction; answers the notices of
// these two migrations.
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
    if (file in PINNED) {
      notices[file] = [...result.stderr.matchAll(/NOTICE:\s+(.*)/g)].map(
        (match) => match[1],
      );
    }
  }
  return notices;
}

function readJson(relative) {
  return JSON.parse(
    fs.readFileSync(path.join(REPOSITORY_ROOT, relative), "utf8"),
  );
}

// The migration set, its order and its registration.
function applyMigrations() {
  const files = migrationFiles();
  const own = files.indexOf(MFA_MIGRATION);
  assert.ok(own > 0, `${MFA_MIGRATION} is present`);
  assert.equal(files[own - 1], PREVIOUS_MIGRATION);
  assert.equal(files[own + 1], OPTIONS_MIGRATION);
  report.migrations.sha256 = Object.fromEntries(
    Object.keys(PINNED).map((file) => [
      file,
      sha256(fs.readFileSync(path.join(MIGRATIONS, file))),
    ]),
  );
  const registered = readJson(
    "governance/migrations/reviewed-migrations.json",
  ).migrations;
  const program = readJson("governance/work-items/index.json").work_items.find(
    (item) => item.work_item_id === PROGRAM_WORK_ITEM,
  );
  const registration = {};
  let previous = PREVIOUS_MIGRATION.replace(/\.sql$/, "");
  for (const [file, pin] of Object.entries(PINNED)) {
    const id = file.replace(/\.sql$/, "");
    const row = registered.find(
      (migration) => migration.artifact_path === `supabase/migrations/${file}`,
    );
    assert.ok(row, `${file} is registered`);
    assert.equal(row.migration_id, id);
    assert.equal(row.migration_kind, "product");
    assert.equal(row.sequence, pin.sequence);
    assert.deepEqual(row.depends_on, [previous]);
    assert.ok(row.work_item_refs.includes(PROGRAM_WORK_ITEM));
    assert.ok(row.decision_refs.includes(PROGRAM_DECISION));
    if (file === MFA_MIGRATION) {
      assert.ok(row.decision_refs.includes(MFA_DECISION));
    }
    assert.ok(typeof row.rollback_plan === "string" && row.rollback_plan !== "");
    registration[id] = assertRegisteredLifecycle(row);
    assert.ok(program.migration_refs.includes(id), `${id} is a Program ref`);
    previous = id;
  }
  assert.ok(program.decision_refs.includes(MFA_DECISION));
  const decision = readJson("governance/decision-log.json").decisions.find(
    (entry) => entry.decision_id === MFA_DECISION,
  );
  assert.ok(decision, `${MFA_DECISION} is recorded in the decision log`);
  assert.equal(decision.status, "accepted");
  assert.deepEqual(decision.work_item_refs, [PROGRAM_WORK_ITEM]);
  assert.ok(
    fs
      .readFileSync(path.join(MIGRATIONS, MFA_MIGRATION), "utf8")
      .split("\n", 5)
      .join("\n")
      .includes(MFA_DECISION),
    "the enrolment migration's header names the decision",
  );
  // A later migration needs its register entry, not an edit of this proof.
  assertTailThenRegistered(files.slice(own + 2), [], OPTIONS_MIGRATION);
  report.migrations.registration = { lifecycle: registration };
  sql(ROLES, "postgres");
  for (const db of [DB, BASE_DB, INVENTORY_DB, BACKFILL_DB]) {
    sql(fixtureFor(db), "postgres");
  }
  report.migrations.notices = applyMigrationsTo(DB, files);
  applyMigrationsTo(BASE_DB, files.slice(0, own));
  applyMigrationsTo(INVENTORY_DB, files.slice(0, own + 2));
  applyMigrationsTo(BACKFILL_DB, files.slice(0, own));
  state.backfillTail = files.slice(own, own + 1);
  report.migrations.applied = files.length;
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
// MIG: the migrations and the catalog they leave
// ---------------------------------------------------------------------------

const TAG = "-- DEV-001 release 6 (DEC-20261201-MFA-ACTIVATION): ";
const APP = "aal1 too, for a never-enrolled account (application scope).";
const PREP = "aal1 too, for a never-enrolled account (preparation scope).";
const LISTED = "listed only with a recorded second factor.";

const marked = (indent, reason, line) =>
  `${indent}${TAG}${reason}\n${line}`;

const lockSub = (variable, change, scope, reason) => [
  `  ${variable} := public.lock_current_attorney_profile(${change});`,
  marked(
    "  ",
    reason,
    `  ${variable} := public.lock_current_attorney_profile_preactivation(${change}, '${scope}');`,
  ),
];

const aalSub = (line, scope, reason) => [
  line,
  marked(
    /^\s*/.exec(line)[0],
    reason,
    line.replace(
      "public.current_session_aal2()",
      `public.attorney_assurance_met('${scope}')`,
    ),
  ),
];

// Each replaced function, its group and the exact substitutions that turn its
// latest earlier body (the base database's) into the migrated one.
const REPLACED = Object.freeze([
  ...[
    "attorney_save_license_claim",
    "attorney_save_insurance_claim",
    "attorney_replace_flagged_license",
    "attorney_replace_flagged_insurance",
    "attorney_withdraw_flagged_claim",
    "attorney_save_practice_area_request",
    "attorney_submit_practice_area_request",
    "attorney_withdraw_practice_area_request",
    "attorney_set_practice_subcategory",
    "resource_begin_practice_area_document",
    "attorney_detach_practice_area_document",
  ].map((name) => [
    name,
    "application",
    [lockSub("v_profile", "false", "application", APP)],
  ]),
  [
    "attorney_submit_application",
    "application",
    [lockSub("v_before", "true", "application", APP)],
  ],
  [
    "resource_finalize_upload",
    "application",
    [
      aalSub(
        "    if public.current_session_aal2() is not true then",
        "application",
        APP,
      ),
    ],
  ],
  [
    "resource_authorize_access",
    "application",
    [
      aalSub(
        "    if v_resource.owner_user_id = v_user and public.current_session_aal2() is true then",
        "application",
        APP,
      ),
    ],
  ],
  [
    "has_resource_metadata_access",
    "application",
    [
      [
        "        or public.current_session_aal2() is true\n",
        "        or public.current_session_aal2() is true\n" +
          marked(
            "        ",
            APP,
            "        or (r.resource_kind = 'practice_area_document' and public.attorney_assurance_met('application') is true)\n",
          ),
      ],
    ],
  ],
  [
    "attorney_save_profile_details",
    "preparation",
    [lockSub("v_before", "true", "preparation", PREP)],
  ],
  ...["attorney_save_profile_photo", "attorney_remove_profile_photo"].map(
    (name) => [
      name,
      "preparation",
      [lockSub("v_profile", "false", "preparation", PREP)],
    ],
  ),
  ...[
    "attorney_set_consultation_offer",
    "attorney_withdraw_consultation_offer",
    "attorney_create_availability_rule",
    "attorney_deactivate_availability_rule",
    "attorney_create_blackout",
    "attorney_remove_blackout",
  ].map((name) => [
    name,
    "preparation",
    [lockSub("v_profile", "true", "preparation", PREP)],
  ]),
  ...[
    ["attorney_application_history", "      and public.current_session_aal2() is true"],
    ["attorney_listing_readiness", "      and public.current_session_aal2() is true"],
    ["attorney_practice_area_standing", "  if public.current_session_aal2() is not true then"],
    ["attorney_profile_photo_status", "    and public.current_session_aal2() is true;"],
    ["attorney_profile_photo_content", "  ) and public.current_session_aal2() is true"],
    ["attorney_profile_photo_requirements", "  if public.current_session_aal2() is not true"],
    ["attorney_consultation_offers", "      and public.current_session_aal2() is true"],
    ["attorney_consultation_offer_options", "  if public.current_session_aal2() is not true then"],
    ["attorney_schedule_calendar", "      and public.current_session_aal2() is true"],
  ].map(([name, line]) => [name, "preparation", [aalSub(line, "preparation", PREP)]]),
  ...[
    ["discovery_attorney_listed", "          and u.account_state = 'active'"],
    ["discovery_jurisdiction_listed", "        and u.account_state = 'active'"],
    ["discovery_presented_set_filtered", "      and u.account_state = 'active'"],
    ["public_attorney_profile", "    and u.account_state = 'active';"],
  ].map(([name, line]) => {
    const indent = /^\s*/.exec(line)[0];
    const semi = line.endsWith(";");
    return [
      name,
      "listing",
      [
        [
          line,
          `${semi ? line.slice(0, -1) : line}\n${marked(indent, LISTED, `${indent}and u.mfa_enrolled_at is not null${semi ? ";" : ""}`)}`,
        ],
      ],
    ];
  }),
  [
    "request_create",
    "listing",
    [
      [
        "  end if;\n  v_path := public.request_referral_path(p_referral_id);",
        [
          "  end if;",
          `  ${TAG}no Request (scheduled or Talk Now) for an attorney whose`,
          "  -- account has not recorded a verified second factor: the directory never lists one, and the marker is never",
          "  -- cleared, so this refuses only a Referral made otherwise.",
          "  if not exists (",
          "    select 1",
          "    from public.attorney_profiles as p",
          "    join public.users as u on u.id = p.user_id",
          "    where p.id = v_referral.attorney_id",
          "      and u.mfa_enrolled_at is not null",
          "  ) then",
          "    return query select 'not_available'::text, null::uuid, 'not_listed'::text;",
          "    return;",
          "  end if;",
          "  v_path := public.request_referral_path(p_referral_id);",
        ].join("\n"),
      ],
    ],
  ],
]);

const SENTENCE = Object.freeze({
  application:
    " DEV-001 release 6 (DEC-20261201-MFA-ACTIVATION): also at single-factor assurance (aal1) for the caller's own applicant or under-review profile while its account has never enrolled a second factor (no verified factor, no enrolment marker, no Staff Profile); otherwise as before.",
  preparation:
    " DEV-001 release 6 (DEC-20261201-MFA-ACTIVATION): also at single-factor assurance (aal1) for the caller's own applicant, under-review or approved profile while its account has never enrolled a second factor (no verified factor, no enrolment marker, no Staff Profile), which is never listed while so; otherwise as before.",
  listing:
    " DEV-001 release 6 (DEC-20261201-MFA-ACTIVATION): only an attorney whose account has recorded a verified second factor (users.mfa_enrolled_at, written once) is listed or may be requested.",
});

const ADDED_FUNCTIONS = Object.freeze(
  [
    "account_has_verified_factor(uuid)",
    "account_record_mfa_enrolment()",
    "attorney_assurance_met(text)",
    "credential_type_options(text)",
    "credential_type_options_guard()",
    "lock_current_attorney_profile_preactivation(boolean,text)",
    "staff_change_credential_type_option(uuid,timestamp with time zone,text,boolean)",
    "staff_create_credential_type_option(text,text)",
    "staff_credential_type_options()",
    "staff_move_credential_type_option(uuid,timestamp with time zone,text)",
    "users_mfa_enrolment_guard()",
  ].sort(),
);
const API_FUNCTIONS = Object.freeze([
  "account_record_mfa_enrolment()",
  "credential_type_options(text)",
  "staff_change_credential_type_option(uuid,timestamp with time zone,text,boolean)",
  "staff_create_credential_type_option(text,text)",
  "staff_credential_type_options()",
  "staff_move_credential_type_option(uuid,timestamp with time zone,text)",
]);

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
  views:
    "select coalesce(string_agg(viewname, '|' order by viewname), '') from pg_views where schemaname = 'public';",
  capability_codes:
    "select coalesce(string_agg(capability_code, '|' order by capability_code), '') from public.capability_definitions;",
  policy_types:
    "select coalesce(string_agg(code, '|' order by code), '') from public.policy_types;",
  table_grants:
    "select coalesce(string_agg(table_name || ':' || grantee || ':' || privilege_type, '|' order by table_name, grantee, privilege_type), '') from information_schema.role_table_grants where table_schema = 'public' and grantee in ('anon', 'authenticated', 'service_role', 'PUBLIC');",
  function_attributes:
    "select coalesce(string_agg(p.oid::regprocedure::text || ':' || pg_get_function_result(p.oid) || ':' || p.provolatile::text || ':' || p.prosecdef::text || ':' || coalesce(array_to_string(p.proconfig, ';'), '') || ':' || p.proowner::regrole::text || ':' || coalesce(array_to_string(p.proacl, ';'), ''), '|' order by p.oid::regprocedure::text), '') from pg_proc p where p.pronamespace = 'public'::regnamespace and p.prokind in ('f', 'p');",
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

const namesOf = (entries) =>
  entries.map((entry) => entry.split(/:(?![^(]*\))/)[0]).sort();

const signatureOf = (name, db = BASE_DB) =>
  sql(
    `select p.oid::regprocedure::text from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = ${lit(name)};`,
    db,
  ).replace(/^public\./, "");

const sourceOf = (signature, db) =>
  sql(
    `select encode(convert_to(prosrc, 'UTF8'), 'base64') from pg_proc where oid = 'public.${signature}'::regprocedure;`,
    db,
  );

const decoded = (base64) =>
  Buffer.from(base64.replace(/\s+/g, ""), "base64").toString("utf8");

const commentOf = (signature, db) =>
  decoded(
    sql(
      `select encode(convert_to(coalesce(obj_description('public.${signature}'::regprocedure, 'pg_proc'), ''), 'UTF8'), 'base64');`,
      db,
    ),
  );

const executors = (signature, db = INVENTORY_DB) =>
  sql(
    `select coalesce(string_agg(r, ',' order by r), '') from unnest(array['anon', 'authenticated', 'service_role']) as r where has_function_privilege(r, 'public.${signature}', 'execute');`,
    db,
  );

async function migrationChecks() {
  await check(
    "MIG-1 the two migrations follow the public booking starts migration in order, their bytes are the pinned bytes, each is registered unapplied (sequences 109 and 110, the Program work item and decision, the enrolment migration also under DEC-20261201-MFA-ACTIVATION, which the Program record and the decision log hold and the enrolment migration's header names), every later migration is registered, and both apply without notices",
    () => {
      for (const [file, pin] of Object.entries(PINNED)) {
        assert.equal(report.migrations.sha256[file], pin.sha256, file);
        assert.deepEqual(report.migrations.notices[file], [], file);
      }
      return report.migrations.registration;
    },
  );
  await check(
    "MIG-2 exactly 38 functions are replaced forward, each byte-for-byte its latest earlier body with only the marked DEV-001 release 6 substitutions (the application and preparation scopes' assurance helpers, the listing predicates' recorded second factor, and request_create's refusal), with its signature, result, volatility, security mode, search_path, owner and privileges unchanged and its comment the earlier comment with its one DEV-001 release 6 sentence",
    () => {
      for (const [name, group, substitutions] of REPLACED) {
        const signature = signatureOf(name);
        let expected = decoded(sourceOf(signature, BASE_DB));
        for (const [before, after] of substitutions) {
          assert.equal(
            expected.split(before).length - 1,
            1,
            `${name}: one occurrence of ${before}`,
          );
          expected = expected.replace(before, after);
        }
        assert.equal(decoded(sourceOf(signature, INVENTORY_DB)), expected, name);
        const attributes = (db) =>
          sql(
            `select pg_get_function_result(p.oid) || ':' || p.provolatile::text || ':' || p.prosecdef::text || ':' || coalesce(array_to_string(p.proconfig, ';'), '') || ':' || p.proowner::regrole::text || ':' || coalesce(array_to_string(p.proacl, ';'), '') from pg_proc p where p.oid = 'public.${signature}'::regprocedure;`,
            db,
          );
        assert.equal(attributes(INVENTORY_DB), attributes(BASE_DB), name);
        assert.equal(
          commentOf(signature, INVENTORY_DB),
          commentOf(signature, BASE_DB) + SENTENCE[group],
          name,
        );
      }
      return { replaced: REPLACED.length };
    },
  );
  await check(
    "MIG-3 the catalog the two migrations leave differs from the catalog before them only by users.mfa_enrolled_at with its guard trigger, the credential option relation (row security on, no policy, no API grant) with its columns, constraints, indexes and guard triggers, the eleven added functions and the 38 replaced bodies; no view, capability code, policy type, policy or other table grant changes, and lock_current_attorney_profile and current_session_aal2 are unchanged",
    () => {
      const relations = listingDelta("relations");
      assert.deepEqual(relations.removed, []);
      assert.deepEqual(relations.added, [
        "i:credential_type_options_label_idx:false:false",
        "i:credential_type_options_list_idx:false:false",
        "i:credential_type_options_pkey:false:false",
        "i:credential_type_options_position_key:false:false",
        "r:credential_type_options:true:false",
      ]);
      const columns = listingDelta("columns");
      assert.deepEqual(columns.removed, []);
      assert.deepEqual(namesOf(columns.added), [
        "credential_type_options.created_at",
        "credential_type_options.created_by_user_id",
        "credential_type_options.id",
        "credential_type_options.label",
        "credential_type_options.option_kind",
        "credential_type_options.retired_at",
        "credential_type_options.sort_position",
        "credential_type_options.updated_at",
        "users.mfa_enrolled_at",
      ]);
      assert.ok(
        columns.added.includes(
          "users.mfa_enrolled_at:timestamp with time zone:YES:",
        ),
      );
      const constraints = listingDelta("constraints");
      assert.deepEqual(constraints.removed, []);
      assert.ok(
        constraints.added.every((entry) =>
          entry.startsWith("credential_type_options."),
        ),
      );
      assert.equal(constraints.added.length, 6);
      const indexes = listingDelta("indexes");
      assert.deepEqual(indexes.removed, []);
      assert.equal(indexes.added.length, 4);
      const triggers = listingDelta("triggers");
      assert.deepEqual(triggers.removed, []);
      assert.deepEqual(namesOf(triggers.added), [
        "credential_type_options.credential_type_options_guard",
        "credential_type_options.credential_type_options_no_truncate",
        "users.users_mfa_enrolment_guard",
      ]);
      for (const name of [
        "policies",
        "views",
        "capability_codes",
        "policy_types",
        "table_grants",
      ]) {
        assert.deepEqual(listingDelta(name), { added: [], removed: [] }, name);
      }
      const attributes = listingDelta("function_attributes");
      assert.deepEqual(attributes.removed, []);
      assert.deepEqual(namesOf(attributes.added), ADDED_FUNCTIONS);
      const bodies = listingDelta("function_bodies");
      const replaced = REPLACED.map(([name]) => signatureOf(name)).sort();
      assert.deepEqual(namesOf(bodies.removed), replaced);
      assert.deepEqual(
        namesOf(bodies.added),
        [...replaced, ...ADDED_FUNCTIONS].sort(),
      );
      for (const fixed of [
        "lock_current_attorney_profile(boolean)",
        "current_session_aal2()",
        "lock_current_capability_staff(text,uuid)",
        "has_staff_capability(text,uuid,boolean)",
        "attorney_start_application()",
        "attorney_set_instant_intent(boolean)",
        "scheduling_touch_session()",
      ]) {
        assert.equal(
          sourceOf(fixed, INVENTORY_DB),
          sourceOf(fixed, BASE_DB),
          fixed,
        );
      }
      return { added_functions: ADDED_FUNCTIONS.length };
    },
  );
  await check(
    "MIG-4 every added function pins search_path pg_catalog, pg_temp and is commented as DEV-001 release 6; the recorder and the option reads and commands are security definer, take no actor argument and are executable by authenticated only; the assurance helpers, the factor read and the guards are executable by no API role",
    () => {
      for (const signature of ADDED_FUNCTIONS) {
        const [config, definer] = sql(
          `select coalesce(array_to_string(p.proconfig, ';'), '') || '|' || p.prosecdef::text from pg_proc p where p.oid = 'public.${signature}'::regprocedure;`,
          INVENTORY_DB,
        ).split("|");
        assert.equal(config.split(";")[0], "search_path=pg_catalog, pg_temp");
        const api = API_FUNCTIONS.includes(signature);
        assert.equal(definer, api ? "true" : "false", signature);
        assert.equal(executors(signature), api ? "authenticated" : "", signature);
        assert.match(commentOf(signature, INVENTORY_DB), /^DEV-001 release 6/);
        assert.doesNotMatch(
          sql(
            `select pg_get_function_identity_arguments('public.${signature}'::regprocedure);`,
            INVENTORY_DB,
          ),
          /actor|p_user|p_staff|reviewer/,
          signature,
        );
      }
      assert.equal(
        sql(
          "select coalesce(string_agg(grantee || ':' || privilege_type, ','), '') from information_schema.role_table_grants where table_schema = 'public' and table_name = 'credential_type_options' and grantee in ('anon', 'authenticated', 'service_role', 'PUBLIC');",
          INVENTORY_DB,
        ),
        "",
      );
      return { api: API_FUNCTIONS };
    },
  );
}

// ---------------------------------------------------------------------------
// Synthetic configuration and accounts (test data only)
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

const factor = (account, status = "verified") =>
  sql(
    `insert into auth.mfa_factors (id, user_id, friendly_name, factor_type, status) values ('${uid()}', '${account.auth}', 'synthetic', 'totp', '${status}');`,
  );

// The owner records the marker directly (the fixture's own enrolled accounts).
const enrol = (account) =>
  sql(
    `update public.users set mfa_enrolled_at = statement_timestamp() where id = '${account.user}';`,
  );

function policy(type, jurisdiction, parameters) {
  const id = uid();
  sql(
    `insert into public.policy_versions (id, policy_type_code, jurisdiction_id, regulatory_mode_id, version_label, parameters, status, effective_from, development_only)
     values ('${id}', ${lit(type)}, ${lit(jurisdiction)}, null, ${lit(`synthetic-${type}-${id.slice(0, 8)}`)}, ${lit(parameters)}::jsonb, 'draft', now() - interval '1 hour', true);`,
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

const SCHEDULING = Object.freeze({
  hold_response_window_seconds: 900,
  hold_pre_slot_interval_seconds: 300,
  pending_hold_cap: 500,
  minimum_notice_seconds: 3600,
  instant_request_response_window_seconds: 900,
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

const VIDEO = "synthetic_video";
const PLATFORM = Object.freeze({
  permitted_durations_minutes: [30, 60],
  permitted_modalities: [VIDEO],
});

let licenceNumber = 0;

function licence(profile, jurisdiction) {
  licenceNumber += 1;
  const id = uid();
  const evidence = uid();
  sql(
    `insert into public.licenses (id, attorney_id, jurisdiction_id, license_number, reported_status) values ('${id}', '${profile}', '${jurisdiction}', 'SYN-R6M-LIC-${String(licenceNumber).padStart(4, "0")}', 'synthetic-active');
     insert into public.verification_evidence (id, jurisdiction_id, source_type, source_reference, retrieved_at, retrieved_by_user_id, evidence_summary, verification_method, discrepancy_flag)
       values ('${evidence}', '${jurisdiction}', 'synthetic register', 'synthetic entry', now() - interval '1 hour', '${world.staff.user}', 'synthetic evidence', 'synthetic lookup', false);
     insert into public.verification_evidence_subjects (verification_evidence_id, license_id) values ('${evidence}', '${id}');`,
  );
}

// One synthetic attorney profile in a stage; an approved one is licensed in A
// with fresh evidence, available all day and priced (listable but for the
// account's enrolment).
function attorney(name, stage) {
  const account = newAccount();
  const profile = uid();
  sql(
    `insert into public.attorney_profiles (id, user_id, profile_state, display_name, years_experience) values ('${profile}', '${account.user}', '${stage}', ${lit(name)}, 7);`,
  );
  if (stage === "approved") {
    licence(profile, world.A);
    for (let weekday = 1; weekday <= 7; weekday += 1) {
      sql(
        `insert into public.availability_rules (attorney_id, rule_kind, timezone_name, weekday, local_start_time, local_end_time, effective_from, active)
         values ('${profile}', 'recurring', 'UTC', ${weekday}, '00:00', '24:00', current_date - 7, true);`,
      );
    }
    sql(
      `insert into public.attorney_consultation_offers (attorney_id, modality, duration_minutes, listed_price_minor, currency_code) values ('${profile}', ${lit(VIDEO)}, 30, 5000, 'XTS');`,
    );
  }
  return { ...account, profile, name };
}

function staffMember(capabilities) {
  const account = newAccount();
  sql(
    `insert into public.staff_profiles (user_id, staff_state) values ('${account.user}', 'active');`,
  );
  for (const capability of capabilities) {
    sql(
      `insert into public.capability_grants (id, user_id, capability_code, granted_by_user_id, jurisdiction_id, granted_at, expires_at, revoked_at)
       values ('${uid()}', '${account.user}', ${lit(capability)}, '${world.staff.user}', null, now() - interval '1 day', null, null);`,
    );
  }
  return account;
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

function seed() {
  world.staff = newAccount();
  sql(
    `insert into public.staff_profiles (user_id, staff_state) values ('${world.staff.user}', 'active');`,
  );
  sql("select public.record_deployment_environment('development', null);");
  policy("bookability", null, { presence_window_seconds: 600 });
  policy("fee", null, PLATFORM);
  world.A = uid();
  sql(
    `insert into public.jurisdictions (id, code, name, region_type, lifecycle_state) values ('${world.A}', 'SYN_R6M_A', 'Synthetic R6M A', 'synthetic', 'unsupported');`,
  );
  policy("eligibility", world.A, ELIGIBILITY);
  policy("scheduling", world.A, SCHEDULING);
  policy("referral", world.A, { outcome_codes: ["synthetic_closed"] });
  policy("fee", world.A, FEE);
  // Applicants: never enrolled (ann), a verified factor (fid), the marker
  // (rem), an unverified factor only (unv), for the recorder (rec), with a
  // Staff Profile (stf); under review (rev); approved (una, never enrolled;
  // enr, enrolled); suspended (sus).
  world.ann = attorney("Ann Synthetic", "applicant");
  world.fid = attorney("Fid Synthetic", "applicant");
  factor(world.fid);
  world.rem = attorney("Rem Synthetic", "applicant");
  enrol(world.rem);
  world.unv = attorney("Unv Synthetic", "applicant");
  factor(world.unv, "unverified");
  world.rec = attorney("Rec Synthetic", "applicant");
  world.stf = attorney("Stf Synthetic", "applicant");
  sql(
    `insert into public.staff_profiles (user_id, staff_state) values ('${world.stf.user}', 'deactivated');`,
  );
  world.rev = attorney("Rev Synthetic", "under_review");
  world.una = attorney("Una Synthetic", "approved");
  world.enr = attorney("Enr Synthetic", "approved");
  enrol(world.enr);
  world.sus = attorney("Sus Synthetic", "suspended");
  world.client = newClient();
  world.config = staffMember(["manage_jurisdiction_configuration"]);
  factor(world.config);
  enrol(world.config);
  world.other = staffMember(["view_operations"]);
  factor(world.other);
  enrol(world.other);
}

const EVIDENCE = Object.freeze([
  "slot_holds",
  "bookability_evaluations",
  "eligibility_evaluations",
  "consultation_requests",
  "referrals",
  "audit_events",
]);

function evidenceCounts() {
  return Object.fromEntries(
    EVIDENCE.map((table) => [
      table,
      Number(sql(`select count(*) from public.${table};`)),
    ]),
  );
}

// ---------------------------------------------------------------------------
// A: attorney session assurance
// ---------------------------------------------------------------------------

// The own pre-activation calls of one applicant, each as one request.
function applicationCalls(lawyer, options = {}) {
  const at = (statement) => as("authenticated", lawyer.auth, statement, options);
  return {
    details: at(
      `select public.attorney_save_profile_details('applicant', ${lit(lawyer.name)}, 'Synthetic headline', 'Synthetic biography', 6);`,
    ),
    licence: at(
      `select public.attorney_save_license_claim(null, null, '${world.A}', ${lit(`SYN-R6M-${lawyer.name.slice(0, 3).toUpperCase()}`)}, 'Synthetic admission', null, null);`,
    ),
    insurance: at(
      `select public.attorney_save_insurance_claim(null, null, '${world.A}', 'Synthetic insurer', null, null, null, null, null, null, null);`,
    ),
    rule: at(
      `select outcome from public.attorney_create_availability_rule('recurring', 'UTC', 2, null, '09:00', '11:00', current_date, null);`,
    ),
    blackout: at(
      `select outcome from public.attorney_create_blackout(now() + interval '3 days', now() + interval '3 days 2 hours', null);`,
    ),
    offer: at(
      `select outcome from public.attorney_set_consultation_offer(${lit(VIDEO)}, 30, 6000, 'XTS');`,
    ),
    offers: at("select count(*) from public.attorney_consultation_offers();"),
    options: at(
      "select count(*) from public.attorney_consultation_offer_options();",
    ),
    calendar: at(
      "select count(*) from public.attorney_schedule_calendar(current_date, 7);",
    ),
    readiness: at("select count(*) from public.attorney_listing_readiness();"),
    photo: at(
      "select count(*) from public.attorney_profile_photo_requirements();",
    ),
  };
}

const REFUSED = Object.freeze({
  details: "denied",
  licence: "denied",
  insurance: "denied",
  rule: "denied",
  blackout: "denied",
  offer: "denied",
  offers: "0",
  options: "0",
  calendar: "0",
  readiness: "0",
  photo: "0",
});

async function assuranceChecks() {
  await check(
    "A-1 a never-enrolled applicant (no verified factor, no marker, no Staff Profile) at single-factor assurance (aal1) saves its own details, licence and insurance claims, weekly hours, time off and a fee, reads its own offers, fee options, calendar, listing readiness and photo configuration, and submits its own application (applicant to under_review, audited as before); every call writes exactly what the same call writes at aal2",
    () => {
      const before = Number(
        sql(
          `select count(*) from public.audit_events where actor_user_id = '${world.ann.user}';`,
        ),
      );
      const calls = applicationCalls(world.ann);
      assert.deepEqual(calls, {
        details: "applied",
        licence: "applied",
        insurance: "applied",
        rule: "created",
        blackout: "created",
        offer: "created",
        offers: "1",
        options: "1",
        calendar: calls.calendar,
        readiness: "1",
        photo: calls.photo,
      });
      assert.ok(Number(calls.calendar) > 0, "the calendar has open hours");
      assert.equal(
        as(
          "authenticated",
          world.ann.auth,
          "select public.attorney_submit_application();",
        ),
        "applied",
      );
      assert.equal(
        sql(
          `select profile_state from public.attorney_profiles where id = '${world.ann.profile}';`,
        ),
        "under_review",
      );
      assert.equal(
        as(
          "authenticated",
          world.ann.auth,
          "select count(*) from public.attorney_application_history();",
        ),
        "1",
      );
      const after = Number(
        sql(
          `select count(*) from public.audit_events where actor_user_id = '${world.ann.user}';`,
        ),
      );
      assert.ok(after >= before + 7, `${after - before} audit events`);
      return calls;
    },
  );
  await check(
    "A-2 the same calls are refused at aal1 (denied, or no row) once the account holds a verified factor (no marker yet), and once the marker is recorded (no factor); an unverified factor alone does not count as enrolment",
    () => {
      assert.deepEqual(applicationCalls(world.fid), REFUSED);
      assert.deepEqual(applicationCalls(world.rem), REFUSED);
      const unverified = applicationCalls(world.unv);
      assert.equal(unverified.details, "applied");
      assert.equal(unverified.licence, "applied");
      return { unverified };
    },
  );
  await check(
    "A-3 the scope's stages: under review at aal1 a never-enrolled profile changes its headline (applied) and each application write answers its own stage rule (locked); approved and never enrolled it prepares (hours created, fee created, readiness read) but every application write is refused (denied); suspended, or with a Staff Profile of any state, everything is refused",
    () => {
      const at = (lawyer, statement) =>
        as("authenticated", lawyer.auth, statement);
      assert.equal(
        at(
          world.rev,
          `select public.attorney_save_profile_details('under_review', ${lit(world.rev.name)}, 'New synthetic headline', null, 7);`,
        ),
        "applied",
      );
      assert.equal(
        at(
          world.rev,
          `select public.attorney_save_license_claim(null, null, '${world.A}', 'SYN-R6M-REV', null, null, null);`,
        ),
        "locked",
      );
      assert.equal(
        at(world.rev, "select public.attorney_submit_application();"),
        "locked",
      );
      assert.equal(
        at(
          world.una,
          "select outcome from public.attorney_create_availability_rule('recurring', 'UTC', 3, null, '09:00', '10:00', current_date, null);",
        ),
        "created",
      );
      assert.equal(
        at(
          world.una,
          `select outcome from public.attorney_set_consultation_offer(${lit(VIDEO)}, 60, 9000, 'XTS');`,
        ),
        "created",
      );
      assert.equal(
        at(world.una, "select count(*) from public.attorney_listing_readiness();"),
        "1",
      );
      assert.equal(
        at(
          world.una,
          `select public.attorney_save_license_claim(null, null, '${world.A}', 'SYN-R6M-UNA2', null, null, null);`,
        ),
        "denied",
      );
      assert.deepEqual(applicationCalls(world.sus), REFUSED);
      assert.deepEqual(applicationCalls(world.stf), REFUSED);
    },
  );
  await check(
    "A-4 privileged attorney functions stay at aal2 for a never-enrolled account: at aal1 Talk Now's switch and presence, the workspace counts, the Talk Now status, the request queue, the consultations and the legacy practice-area request answer denied or nothing, while the enrolled approved attorney at aal2 is answered (the controls)",
    () => {
      const calls = (lawyer, options = {}) => ({
        intent: as(
          "authenticated",
          lawyer.auth,
          "select public.attorney_set_instant_intent(false);",
          options,
        ),
        touch: as(
          "authenticated",
          lawyer.auth,
          "select count(*) from public.scheduling_touch_session();",
          options,
        ),
        counts: as(
          "authenticated",
          lawyer.auth,
          "select count(*) from public.attorney_activity_counts(now() - interval '1 day', now());",
          options,
        ),
        instant: as(
          "authenticated",
          lawyer.auth,
          "select count(*) from public.attorney_instant_status();",
          options,
        ),
        requests: as(
          "authenticated",
          lawyer.auth,
          "select count(*) from public.attorney_requests();",
          options,
        ),
        consultations: as(
          "authenticated",
          lawyer.auth,
          "select count(*) from public.attorney_consultations();",
          options,
        ),
        legacy: as(
          "authenticated",
          lawyer.auth,
          `select outcome from public.attorney_request_practice_area(null, '${world.A}', '${uid()}');`,
          options,
        ),
      });
      const una = calls(world.una);
      assert.equal(una.intent, "denied");
      assert.equal(una.counts, "0");
      assert.equal(una.instant, "0");
      assert.equal(una.requests, "0");
      assert.equal(una.consultations, "0");
      assert.notEqual(una.legacy, "created");
      const control = calls(world.enr, { aal: "aal2" });
      assert.equal(control.intent, "unchanged");
      assert.ok(Number(control.counts) > 0, control.counts);
      assert.equal(control.instant, "1");
      return { una, control };
    },
  );
  await check(
    "A-5 staff are unchanged: a staff member with the configuration capability is refused at aal1 (has_staff_capability false, a jurisdiction creation denied) and allowed at aal2",
    () => {
      assert.equal(
        as(
          "authenticated",
          world.config.auth,
          "select public.has_staff_capability('manage_jurisdiction_configuration', null, false);",
        ),
        "f",
      );
      assert.equal(
        as(
          "authenticated",
          world.config.auth,
          "select outcome from public.staff_create_jurisdiction('SYN_R6M_Z', 'Synthetic R6M Z', 'synthetic');",
        ),
        "denied",
      );
      assert.equal(
        as(
          "authenticated",
          world.config.auth,
          "select outcome from public.staff_create_jurisdiction('SYN_R6M_Z', 'Synthetic R6M Z', 'synthetic');",
          { aal: "aal2" },
        ),
        "created",
      );
    },
  );
  await check(
    "A-6 the recorder: at aal1 (or with no session) it records nothing (denied); at aal2 it records the marker once with one audit event (recorded), then answers already_recorded and writes nothing; anon and service_role cannot execute it; afterwards the account's single-factor calls are refused even after its factor is removed",
    () => {
      const recorded = () =>
        sql(
          `select (mfa_enrolled_at is not null)::text from public.users where id = '${world.rec.user}';`,
        );
      const events = () =>
        Number(
          sql(
            `select count(*) from public.audit_events where actor_user_id = '${world.rec.user}' and action_code = 'account_mfa_enrolment_recorded';`,
          ),
        );
      assert.equal(
        as(
          "authenticated",
          world.rec.auth,
          "select public.account_record_mfa_enrolment();",
        ),
        "denied",
      );
      assert.equal(
        as("authenticated", null, "select public.account_record_mfa_enrolment();"),
        "denied",
      );
      assert.equal(recorded(), "false");
      assert.equal(
        applicationCalls(world.rec).details,
        "applied",
        "never enrolled yet",
      );
      factor(world.rec);
      assert.equal(
        as(
          "authenticated",
          world.rec.auth,
          "select public.account_record_mfa_enrolment();",
          { aal: "aal2" },
        ),
        "recorded",
      );
      assert.equal(recorded(), "true");
      assert.equal(events(), 1);
      assert.equal(
        sql(
          `select actor_type || ':' || resource_type || ':' || resource_id::text from public.audit_events where actor_user_id = '${world.rec.user}' and action_code = 'account_mfa_enrolment_recorded';`,
        ),
        `attorney:user:${world.rec.user}`,
      );
      assert.equal(
        as(
          "authenticated",
          world.rec.auth,
          "select public.account_record_mfa_enrolment();",
          { aal: "aal2" },
        ),
        "already_recorded",
      );
      assert.equal(events(), 1);
      for (const role of ["anon", "service_role"]) {
        assert.equal(
          as(role, null, "select public.account_record_mfa_enrolment();"),
          "ERROR 42501",
          role,
        );
      }
      sql(
        `delete from auth.mfa_factors where user_id = '${world.rec.auth}';`,
      );
      assert.deepEqual(applicationCalls(world.rec), REFUSED);
    },
  );
  await check(
    "A-7 the marker is written once: for the owner and service_role, clearing it or changing it fails (55000) and changes nothing, an account is never inserted with it (23514), another column of a marked account still changes, and authenticated cannot update users at all",
    () => {
      const marker = () =>
        sql(
          `select mfa_enrolled_at::text from public.users where id = '${world.rem.user}';`,
        );
      const before = marker();
      assert.ok(before !== "");
      assert.equal(
        ownerError(
          `update public.users set mfa_enrolled_at = null where id = '${world.rem.user}';`,
        ),
        "55000",
      );
      assert.equal(
        ownerError(
          `update public.users set mfa_enrolled_at = mfa_enrolled_at + interval '1 second' where id = '${world.rem.user}';`,
        ),
        "55000",
      );
      assert.equal(
        as(
          "service_role",
          null,
          `update public.users set mfa_enrolled_at = null where id = '${world.rem.user}';`,
        ),
        "ERROR 55000",
      );
      const auth = uid();
      assert.equal(
        ownerError(
          `insert into auth.users (id) values ('${auth}'); insert into public.users (auth_user_id, account_state, mfa_enrolled_at) values ('${auth}', 'active', now());`,
        ),
        "23514",
      );
      sql(
        `update public.users set display_name = 'Synthetic Rem' where id = '${world.rem.user}';`,
      );
      assert.equal(marker(), before);
      assert.equal(
        as(
          "authenticated",
          world.rem.auth,
          `update public.users set mfa_enrolled_at = null where id = '${world.rem.user}';`,
        ),
        "ERROR 42501",
      );
      assert.equal(marker(), before);
    },
  );
}

// ---------------------------------------------------------------------------
// L: listing, bookability and Talk Now
// ---------------------------------------------------------------------------

function listed(lawyer) {
  return {
    listed: sql(
      `select public.discovery_attorney_listed('${lawyer.profile}', '${world.A}')::text;`,
    ),
    profile: as(
      "anon",
      null,
      `select count(*) from public.public_attorney_profile('${lawyer.profile}', '${world.A}');`,
    ),
    presented: sql(
      `select count(*) from public.discovery_presented_set('${world.A}', null, 'any', null) s where s.attorney_id = '${lawyer.profile}' and s.display_position is not null;`,
    ),
    starts: as(
      "anon",
      null,
      `select count(*) from public.public_attorney_booking_starts('${lawyer.profile}', '${world.A}', ${lit(VIDEO)}, 30, clock_timestamp(), clock_timestamp() + interval '7 days');`,
    ),
    cards: as(
      "anon",
      null,
      `select count(*) from public.public_directory_card_details('${world.A}', array['${lawyer.profile}']::uuid[]);`,
    ),
  };
}

async function listingChecks() {
  await check(
    "L-1 an approved, licensed, eligible, available and priced attorney whose account never enrolled a second factor is not listed (discovery, the public profile, the presented set, the booking starts and the card read all answer nothing), while the same attorney with the recorded marker is listed (the control)",
    () => {
      const una = listed(world.una);
      assert.deepEqual(una, {
        listed: "false",
        profile: "0",
        presented: "0",
        starts: "0",
        cards: "0",
      });
      const enr = listed(world.enr);
      assert.equal(enr.listed, "true");
      assert.equal(enr.profile, "1");
      assert.equal(enr.presented, "1");
      assert.ok(Number(enr.starts) > 0);
      assert.equal(enr.cards, "1");
      return { una, enr };
    },
  );
  await check(
    "L-2 the unenrolled attorney cannot be booked: a client's Referral to them is refused and leaves no Referral, and a Request on a Referral made otherwise (planted) answers not_available (not_listed) and writes nothing (no Request, Hold, evaluation or audit event); Talk Now's switch and presence stay refused at aal1",
    () => {
      const before = evidenceCounts();
      const referral = as(
        "authenticated",
        world.client.auth,
        `select outcome from public.referral_create_filtered('${world.client.intake}', '${world.una.profile}', '${world.A}', null, 'scheduled', 'any', 1, null, null, null);`,
      );
      assert.notEqual(referral, "created");
      assert.deepEqual(evidenceCounts(), before);
      const planted = uid();
      // Planted by the owner with triggers and deferred checks bypassed (the
      // disposable cluster's superuser): a Referral the directory never made.
      sql(
        `set session_replication_role = replica;
         insert into public.referrals (id, intake_id, attorney_id, jurisdiction_id, attempt_ordinal, allocation_method) values ('${planted}', '${world.client.intake}', '${world.una.profile}', '${world.A}', 90, 'client_selected');
         reset session_replication_role;`,
      );
      const counts = evidenceCounts();
      const start = sql(
        "select to_char(date_trunc('hour', now()) + interval '2 days 10 hours', 'YYYY-MM-DD\"T\"HH24:MI:SS\"Z\"');",
      );
      assert.equal(
        as(
          "authenticated",
          world.client.auth,
          `select outcome || '|' || coalesce(problem, '') from public.request_create('${planted}', 'scheduled', ${lit(VIDEO)}, 30, ${lit(start)}, null);`,
        ),
        "not_available|not_listed",
      );
      assert.equal(
        as(
          "authenticated",
          world.client.auth,
          `select outcome || '|' || coalesce(problem, '') from public.request_create('${planted}', 'instant', ${lit(VIDEO)}, 30, null, null);`,
        ),
        "not_available|not_listed",
      );
      assert.deepEqual(evidenceCounts(), counts);
      assert.equal(
        as(
          "authenticated",
          world.una.auth,
          "select public.attorney_set_instant_intent(true);",
        ),
        "denied",
      );
      return { referral };
    },
  );
  await check(
    "L-3 the recorded marker alone lists the same attorney (account state, not session): once it is recorded the attorney is listed while no attorney session exists, and a Referral to them is created",
    () => {
      enrol(world.una);
      const una = listed(world.una);
      assert.equal(una.listed, "true");
      assert.equal(una.profile, "1");
      assert.equal(una.presented, "1");
      const other = newClient();
      assert.equal(
        as(
          "authenticated",
          other.auth,
          `select outcome from public.referral_create_filtered('${other.intake}', '${world.una.profile}', '${world.A}', null, 'scheduled', 'any', 1, null, null, null);`,
        ),
        "created",
      );
      return una;
    },
  );
}

// ---------------------------------------------------------------------------
// B: the backfill
// ---------------------------------------------------------------------------

async function backfillChecks() {
  await check(
    "B-1 the backfill: on a database migrated to just before the enrolment migration, with synthetic accounts, applying it (psql -1) records the marker for exactly the accounts with a verified factor and those that acted as an attorney (an audit event as attorney), each at the migration's one instant, and for no account with only an unverified factor, only client activity, or nothing; it writes no audit event",
    () => {
      const account = () => {
        const auth = uid();
        const user = uid();
        sql(
          `insert into auth.users (id) values ('${auth}'); insert into public.users (id, auth_user_id, account_state) values ('${user}', '${auth}', 'active');`,
          BACKFILL_DB,
        );
        return { auth, user };
      };
      const verified = account();
      const unverified = account();
      const acted = account();
      const client = account();
      const none = account();
      sql(
        `insert into auth.mfa_factors (id, user_id, factor_type, status) values ('${uid()}', '${verified.auth}', 'totp', 'verified'), ('${uid()}', '${unverified.auth}', 'totp', 'unverified');
         insert into public.audit_events (actor_user_id, actor_type, action_code, resource_type, resource_id, occurred_at) values ('${acted.user}', 'attorney', 'attorney_profile_details_revised', 'attorney_profile', '${uid()}', now() - interval '1 day'), ('${client.user}', 'client', 'intake_created', 'intake', '${uid()}', now() - interval '1 day');`,
        BACKFILL_DB,
      );
      const events = sql("select count(*) from public.audit_events;", BACKFILL_DB);
      applyMigrationsTo(BACKFILL_DB, state.backfillTail);
      const marks = Object.fromEntries(
        Object.entries({ verified, unverified, acted, client, none }).map(
          ([key, value]) => [
            key,
            sql(
              `select coalesce(mfa_enrolled_at::text, '') from public.users where id = '${value.user}';`,
              BACKFILL_DB,
            ),
          ],
        ),
      );
      assert.ok(marks.verified !== "");
      assert.equal(marks.acted, marks.verified);
      assert.equal(marks.unverified, "");
      assert.equal(marks.client, "");
      assert.equal(marks.none, "");
      assert.equal(
        sql("select count(*) from public.audit_events;", BACKFILL_DB),
        events,
      );
      return marks;
    },
  );
}

// ---------------------------------------------------------------------------
// C: the credential option lists
// ---------------------------------------------------------------------------

const staffCall = (account, statement, aal = "aal2") =>
  as("authenticated", account.auth, statement, { aal });

const optionVersion = (id) =>
  sql(
    `select to_char(updated_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') from public.credential_type_options where id = '${id}';`,
  );

const activeLabels = (account, kind, aal = "aal1") =>
  as(
    "authenticated",
    account.auth,
    `select 'labels:' || coalesce(string_agg(label, '|' order by sort_position), '') from public.credential_type_options(${lit(kind)});`,
    { aal },
  ).replace(/^labels:/, "");

function createOption(kind, label) {
  const line = staffCall(
    world.config,
    `select outcome || '|' || coalesce(option_id::text, '') from public.staff_create_credential_type_option(${lit(kind)}, ${lit(label)});`,
  );
  const [outcome, id] = line.split("|");
  return { outcome, id };
}

async function optionChecks() {
  await check(
    "C-1 nothing is seeded: both lists start empty for staff and applicants alike",
    () => {
      assert.equal(sql("select count(*) from public.credential_type_options;"), "0");
      assert.equal(
        staffCall(
          world.config,
          "select count(*) from public.staff_credential_type_options();",
        ),
        "0",
      );
      assert.equal(activeLabels(world.fid, "license_type"), "");
    },
  );
  await check(
    "C-2 staff with the configuration capability at aal2 add options at the end of each list (created, one configuration audit event each); a label already in the list (case-insensitive) answers conflict, a malformed label or list invalid; the active options are read in order by any active account (a never-enrolled applicant at aal1, a client), and by no anon caller",
    () => {
      const events = () =>
        Number(
          sql(
            "select count(*) from public.audit_events where action_code like 'credential_type_option.%';",
          ),
        );
      world.full = createOption("license_type", "Synthetic full admission");
      world.phv = createOption("license_type", "Synthetic pro hac vice");
      world.inhouse = createOption("license_type", "Synthetic in-house");
      world.occ = createOption("coverage_type", "Synthetic occurrence");
      for (const created of [world.full, world.phv, world.inhouse, world.occ]) {
        assert.equal(created.outcome, "created");
      }
      assert.equal(events(), 4);
      assert.equal(
        createOption("license_type", "SYNTHETIC FULL ADMISSION").outcome,
        "conflict",
      );
      assert.equal(createOption("license_type", " padded").outcome, "invalid");
      assert.equal(createOption("license_type", "x".repeat(81)).outcome, "invalid");
      assert.equal(createOption("other_kind", "Synthetic").outcome, "invalid");
      assert.equal(events(), 4);
      assert.equal(
        activeLabels(world.unv, "license_type"),
        "Synthetic full admission|Synthetic pro hac vice|Synthetic in-house",
      );
      assert.equal(
        activeLabels(world.client, "coverage_type"),
        "Synthetic occurrence",
      );
      assert.equal(
        as(
          "anon",
          null,
          "select count(*) from public.credential_type_options('license_type');",
        ),
        "ERROR 42501",
      );
    },
  );
  await check(
    "C-3 staff rename an option, retire it (no longer offered to applicants, still listed for staff with its retirement) and restore it, at the version they saw (a stale version answers conflict, the same values unchanged, another option's label conflict), and move one up and down (trading positions; the first one up answers unchanged)",
    () => {
      const change = (option, label, retired, version = optionVersion(option.id)) =>
        staffCall(
          world.config,
          `select public.staff_change_credential_type_option('${option.id}', ${lit(version)}, ${lit(label)}, ${retired});`,
        );
      const stale = optionVersion(world.phv.id);
      assert.equal(
        change(world.phv, "Synthetic pro hac vice admission", false),
        "applied",
      );
      assert.equal(
        change(world.phv, "Synthetic pro hac vice", false, stale),
        "conflict",
      );
      assert.equal(
        change(world.phv, "Synthetic pro hac vice admission", false),
        "unchanged",
      );
      assert.equal(
        change(world.phv, "Synthetic full admission", false),
        "conflict",
      );
      assert.equal(change(world.inhouse, "Synthetic in-house", true), "applied");
      assert.equal(
        activeLabels(world.unv, "license_type"),
        "Synthetic full admission|Synthetic pro hac vice admission",
      );
      assert.equal(
        staffCall(
          world.config,
          `select (retired_at is not null)::text from public.staff_credential_type_options() where option_id = '${world.inhouse.id}';`,
        ),
        "true",
      );
      assert.equal(change(world.inhouse, "Synthetic in-house", false), "applied");
      const move = (option, direction) =>
        staffCall(
          world.config,
          `select public.staff_move_credential_type_option('${option.id}', ${lit(optionVersion(option.id))}, ${lit(direction)});`,
        );
      assert.equal(move(world.inhouse, "up"), "applied");
      assert.equal(
        activeLabels(world.unv, "license_type"),
        "Synthetic full admission|Synthetic in-house|Synthetic pro hac vice admission",
      );
      assert.equal(move(world.full, "up"), "unchanged");
      assert.equal(move(world.full, "down"), "applied");
      assert.equal(
        activeLabels(world.unv, "license_type"),
        "Synthetic in-house|Synthetic full admission|Synthetic pro hac vice admission",
      );
      assert.equal(
        staffCall(
          world.config,
          `select public.staff_move_credential_type_option('${world.full.id}', ${lit(optionVersion(world.full.id))}, 'sideways');`,
        ),
        "invalid",
      );
    },
  );
  await check(
    "C-4 nobody else configures the lists: staff without the capability, the capable staff member at aal1, an attorney and a client are refused (denied; the staff read answers nothing), anon and service_role cannot execute any option function, and a list holds at most 50 options (rate_limited)",
    () => {
      const attempts = (account, aal) => ({
        create: staffCall(
          account,
          "select outcome from public.staff_create_credential_type_option('coverage_type', 'Synthetic refused');",
          aal,
        ),
        change: staffCall(
          account,
          `select public.staff_change_credential_type_option('${world.occ.id}', ${lit(optionVersion(world.occ.id))}, 'Synthetic refused', true);`,
          aal,
        ),
        move: staffCall(
          account,
          `select public.staff_move_credential_type_option('${world.occ.id}', ${lit(optionVersion(world.occ.id))}, 'up');`,
          aal,
        ),
        read: staffCall(
          account,
          "select count(*) from public.staff_credential_type_options();",
          aal,
        ),
      });
      const refused = { create: "denied", change: "denied", move: "denied", read: "0" };
      assert.deepEqual(attempts(world.other, "aal2"), refused);
      assert.deepEqual(attempts(world.config, "aal1"), refused);
      assert.deepEqual(attempts(world.enr, "aal2"), refused);
      assert.deepEqual(attempts(world.client, "aal2"), refused);
      for (const role of ["anon", "service_role"]) {
        for (const statement of [
          "select count(*) from public.credential_type_options('license_type');",
          "select count(*) from public.staff_credential_type_options();",
          "select count(*) from public.staff_create_credential_type_option('coverage_type', 'Synthetic');",
          `select public.staff_change_credential_type_option('${world.occ.id}', now(), 'Synthetic', false);`,
          `select public.staff_move_credential_type_option('${world.occ.id}', now(), 'up');`,
        ]) {
          assert.equal(as(role, null, statement), "ERROR 42501", `${role} ${statement}`);
        }
      }
      for (let index = 2; index <= 50; index += 1) {
        assert.equal(
          createOption("coverage_type", `Synthetic coverage ${index}`).outcome,
          "created",
        );
      }
      assert.equal(
        createOption("coverage_type", "Synthetic coverage 51").outcome,
        "rate_limited",
      );
    },
  );
  await check(
    "C-5 options are never deleted and keep their identity: for the owner a delete, a truncate, a change of list or creator fails (55000); a licence claim keeps the text it was saved with when its option is renamed",
    () => {
      assert.equal(
        ownerError(
          `delete from public.credential_type_options where id = '${world.full.id}';`,
        ),
        "55000",
      );
      assert.equal(
        ownerError("truncate public.credential_type_options;"),
        "55000",
      );
      assert.equal(
        ownerError(
          `update public.credential_type_options set option_kind = 'coverage_type' where id = '${world.full.id}';`,
        ),
        "55000",
      );
      assert.equal(
        ownerError(
          `update public.credential_type_options set created_by_user_id = '${world.staff.user}' where id = '${world.full.id}';`,
        ),
        "55000",
      );
      assert.equal(
        as(
          "authenticated",
          world.unv.auth,
          `select public.attorney_save_license_claim(null, null, '${world.A}', 'SYN-R6M-OPT', 'Synthetic full admission', null, null);`,
        ),
        "applied",
      );
      assert.equal(
        staffCall(
          world.config,
          `select public.staff_change_credential_type_option('${world.full.id}', ${lit(optionVersion(world.full.id))}, 'Synthetic full admission (active)', false);`,
        ),
        "applied",
      );
      assert.equal(
        sql(
          "select license_type from public.licenses where license_number = 'SYN-R6M-OPT';",
        ),
        "Synthetic full admission",
      );
    },
  );
}

// ---------------------------------------------------------------------------

async function main() {
  try {
    startCluster();
    applyMigrations();
    seed();
    report.environment = sql(
      "select environment_class from public.deployment_environment;",
    );
    await migrationChecks();
    await assuranceChecks();
    await listingChecks();
    await backfillChecks();
    await optionChecks();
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
