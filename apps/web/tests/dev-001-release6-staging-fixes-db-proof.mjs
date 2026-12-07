// DEV-001 release 6 staging fixes, disposable local PostgreSQL proof of
// migration 20261220010000_dev_001_staff_policy_selection_modes (synthetic
// data only; no hosted database is touched).
//
// Run: node apps/web/tests/dev-001-release6-staging-fixes-db-proof.mjs
// (PostgreSQL 16 binaries under /usr/lib/postgresql/16/bin). Prints one JSON
// report; exit 0 when every check passes and the cluster is removed.
//
// The defect found on hosted Staging: the staff jurisdiction page and its
// core-policy count asked the selector for every policy with no Regulatory
// Mode, so versions bound to the jurisdiction's development mode (payment
// flow, engagement, cancellation, refund) read "Not decided" and readiness
// stopped at 5 of 6; bookability was asked per jurisdiction although every
// runtime reader selects only the jurisdiction-neutral version.
//
// The proof applies every migration before this one, seeds synthetic
// jurisdictions (one with a single active mode, one with none, one with two),
// reads the staff document and overview with the earlier functions (the
// defect), applies the migration and reads them again; it also checks the
// functions' security settings, that nothing else (the launch gate) reads the
// helper, and, in a copy of the database recorded as production, that the
// helper never selects a development-only version.
//
// H1 (migration 20261220020000_dev_001_staff_batched_scope_reads): the staff
// policy, approvals and verification pages asked each jurisdiction's
// Regulatory Modes and a scoped staff member's scope one call per
// jurisdiction (about 600 calls a page with 52 jurisdictions). The proof
// checks that the two batched reads answer exactly what the per-jurisdiction
// functions answer for each jurisdiction, for a global and a
// jurisdiction-scoped holder, and nothing for a caller without the
// capability, at aal1 or for a non-staff account, with the same security
// settings.
//
// M1 (migration 20261220030000_dev_001_scheduled_response_deadline): a
// scheduled Request's response deadline was its creation plus the scheduled
// response window with no cap, while its Hold (and so the Request) ended
// earlier, at the slot start less the pre-slot interval or the Hold window.
// In a separate copy of the database, the proof creates real scheduled and
// instant Requests through request_create before and after the migration:
// before, the deadline outlives the Hold (the defect); after, it is exactly
// the Hold's expiry, the instant (Talk Now) deadline is unchanged, and the
// integrity guard still refuses any other change of a deadline.
//
// D-A (migration 20261220070000_dev_001_released_authorization_refund): in
// the same booking copy, a scheduled Request's payment is authorized through
// the real paths (client_authorize_payment, the provider's authorization
// event), the client withdraws and the provider's own refund record of the
// cancelled authorization arrives (payment_record_provider_event): before
// the migration a critical unexpected_provider_refund exception opens (the
// defect); after, it is consistent (no_effect, no exception), while an
// unrequested refund of a captured charge, or larger than the released
// authorization, still opens the critical exception.
//
// F18 (migration 20261220080000_dev_001_refund_notification): in the same
// copy, a captured payment is refunded by finance staff
// (staff_request_refund) and the provider confirms it: the client is
// notified once, in-app and by email, linking the payment record; a
// requested refund notifies no one and a replayed confirmation adds nothing.
//
// F6 (migration 20261220100000_dev_001_attorney_time_zone): in the same
// copy, the attorney records a preferred time zone for their own profile
// only (the browser's zone saved once, never replacing a chosen one; a zone
// pg_timezone_names does not know refused), audited, with availability rules
// untouched; a client, anon, a direct table write and single-factor
// assurance are refused.
//
// The UI/UX reconciliation corrections (migrations 20261220110000,
// 20261220120000 and 20261220130000; CORRECTIONS-SPEC items 1 to 16 and the
// owner's decisions of 2026-12-07 on items 21 to 24): in the same copy, two
// more jurisdictions configure the new optional scheduling keys (synthetic
// values) and each scenario has an attorney of its own. Through the real
// paths: the unpaid reservation and the attorney's window from the payment
// confirmation (extended once, then fixed), the minimum response time (not
// sent; the start list), the booking horizon, one unpaid Request per client,
// one open Talk Now per client and per attorney, the presence check at the
// payment confirmation, client overlap, offered_at, not_sent, a Talk Now
// blocking scheduled time (not its overrun), a Talk Now window closing at the
// next Booking, no cancellation after the booked start, and the early end.
//
// The local retest r6fix-2 (migration 20261220140000): the staff
// authenticator-reset document also answers the account's current email
// (display only; the settled recovery contact and its 30-day rule unchanged),
// and one refund the provider reports that Rosuno did not request opens one
// unexpected_provider_refund exception whatever number of its events arrive
// (before the migration, three; a replay adds nothing). For the email the
// fixture's minimal auth.users gains the identity provider's email columns
// and auth.identities (the shape the pass 18g proof uses) in this copy only.
//
// DEV-001 release 6 staging fixes, phase P2 (migrations 20261222010000 to
// 20261222050000; consultation timing, joining and ending): in the same copy
// after every migration, the reference timing model is proved scenario by
// scenario, each in one rolled-back owner transaction with the Booking's start
// planted relative to the transaction's whole minute and the time driven
// through consultation_timing_advance with explicit instants (the
// participants' commands run as the request roles at the real clock), so no
// check depends on the time of day; the legacy model (no keys) is compared
// with the pre-P2 definitions (schema legacy_p2), and every earlier section
// re-runs against the P2 definitions with the keys unset.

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

const ENROLLED = (user) =>
  `do $enrolled$ begin perform set_config('rosuno.mfa_record', 'on', true); update public.users set mfa_enrolled_at = statement_timestamp() where id = '${user}'; end $enrolled$;`;

const BIN = "/usr/lib/postgresql/16/bin";
const PORT = 54440;
const DB = "rosuno_dev001_release6_staging_fixes_proof";
const PRODUCTION_DB = "rosuno_dev001_release6_staging_fixes_production";
const REPOSITORY_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../..",
);
const MIGRATIONS = path.join(REPOSITORY_ROOT, "supabase/migrations");
const PREVIOUS_MIGRATION = "20261219020000_dev_001_public_read_rate_limits.sql";
const OWN = "20261220010000_dev_001_staff_policy_selection_modes.sql";
const OWN_SHA256 =
  "4e5cd942f397bdb6807514403e59efda49739401c1f70e22dc516c1a40db9238";
const OWN_SEQUENCE = 123;
const OWN_DECISIONS = Object.freeze(["DEC-20261205-REFERENCE-CATALOGS"]);
// H1: the batched staff scope reads.
const BATCHED = "20261220020000_dev_001_staff_batched_scope_reads.sql";
const BATCHED_SHA256 =
  "bd535e99c9f36bfd298f7597f8a10bb7889ed8a93b1bbbbbcd2a3e578f714a3c";
const BATCHED_SEQUENCE = 124;
// M1: the scheduled response deadline.
const DEADLINE = "20261220030000_dev_001_scheduled_response_deadline.sql";
const DEADLINE_SHA256 =
  "d7c83d7c3f1ec19d0498f5c61e417a8fde4338fbce36ca0b16bc2d41007862d0";
const DEADLINE_SEQUENCE = 125;
// M3: the payment step's claim of one job type.
const TYPED = "20261220040000_dev_001_matter_job_claim_of_type.sql";
const TYPED_SHA256 =
  "28fb1bd703a2eb6b73a382edc8521d889f4fe676860cdbd44ac24b2f4e72e9e1";
const TYPED_SEQUENCE = 126;
// Talk Now as one attorney-level state.
const TALK = "20261220050000_dev_001_attorney_level_talk_now.sql";
const TALK_SHA256 =
  "9ac70a92cb1054525f0356a349658a277c206304cdbd245699adec7a5cf9c0ef";
const TALK_SEQUENCE = 127;
// Staff directory search over the whole lists.
const SEARCH = "20261220060000_dev_001_staff_directory_search.sql";
const SEARCH_SHA256 =
  "360c3f7369ff015c71518b444db33fa881b6e5569eead0c8d7300260d76c7190";
const SEARCH_SEQUENCE = 128;
const REFUND = "20261220070000_dev_001_released_authorization_refund.sql";
const REFUND_SHA256 =
  "3fc51b6538a2afe6272535f34f9074c8a35f9e5332cd1665d0e74a66b256c15e";
const REFUND_SEQUENCE = 129;
const NOTIFY = "20261220080000_dev_001_refund_notification.sql";
// The latest notification type check (P4 step 6, 20261221060000; P2 step 5,
// 20261222050000, replaced it by v7 keeping every v6 pair).
const LATEST_NOTIFICATION_TYPE_CHECK = "notifications_type_v7_check";
const NOTIFY_SHA256 =
  "520621e75150e53d9666a9c7402cdf306e8bd7116b19b2a7f615155c526d8df5";
const NOTIFY_SEQUENCE = 130;
const MATCH = "20261220090000_dev_001_booking_matter_match.sql";
const MATCH_SHA256 =
  "fa7c5ffbe08566090e8d02c1b7f79ba94ffe62ec200d36041a0ebd0de5c4b26c";
const MATCH_SEQUENCE = 131;
const ZONE = "20261220100000_dev_001_attorney_time_zone.sql";
const ZONE_SHA256 =
  "708a4a188a84e5561e069d0947a024e72f3574b38709f63af57638cb0f0f2cf4";
const ZONE_SEQUENCE = 132;
// The UI/UX reconciliation corrections (CORRECTIONS-SPEC items 1 to 18 and 21
// to 24; the owner's decisions of 2026-12-07).
const LIFE = "20261220110000_dev_001_booking_payment_lifecycle.sql";
const LIFE_SHA256 =
  "bb534a9e10015428a21a469b6a3150a644cc2cbe6f10fe2658b868deef7bf6b9";
const LIFE_SEQUENCE = 133;
const SCHED = "20261220120000_dev_001_scheduling_corrections.sql";
const SCHED_SHA256 =
  "cc29ea5b40ee4e16b83d2dcd538b4d15e34b03513dee5127755ccbf007ca0c46";
const SCHED_SEQUENCE = 134;
const CONS = "20261220130000_dev_001_consultation_corrections.sql";
const CONS_SHA256 =
  "d79098d56a486ee983da1dc6d4a74550e4af86cfcbd84f13a234ce2c5e3f9ac1";
const CONS_SEQUENCE = 135;
// The local retest r6fix-2 (batch 1).
const RETEST = "20261220140000_dev_001_retest_corrections.sql";
const RETEST_SHA256 =
  "b0d0deca2feaaa541420629d8c4825b7d3cd069692605a7531fc2f83f3ce33cf";
const RETEST_SEQUENCE = 136;
// DEV-001 release 6 staging fixes, phase P4 (the complete scheduling model):
// each migration's bytes and register sequence, in order.
const P4_MIGRATIONS = Object.freeze([
  {
    key: "keys",
    id: "MIG-P4-1",
    what: "scheduling policy keys",
    file: "20261221010000_dev_001_p4_scheduling_policy_keys.sql",
    sha256: "0c7ba89797be929b446258720b6b4cc1d12e33f154f775b2bacedd95bd9bf366",
    sequence: 137,
  },
  {
    key: "settings",
    id: "MIG-P4-2",
    what: "attorney scheduling settings, client time zones and notification preferences",
    file: "20261221020000_dev_001_p4_attorney_scheduling_settings.sql",
    sha256: "d9b1a12a62759e071462bbce22cbb29629b3331a343aaa19a54e77a8dcd8cffe",
    sequence: 138,
  },
  {
    key: "grid",
    id: "MIG-P4-3",
    what: "protected intervals, buffers and start grid",
    file: "20261221030000_dev_001_p4_protected_intervals_buffers_grid.sql",
    sha256: "533319656d8ca3358180e172c0d76fc69577aa6ac727d885e44e725a985624e8",
    sequence: 139,
  },
  {
    key: "fit",
    id: "MIG-P4-4",
    what: "Talk Now fit and state",
    file: "20261221040000_dev_001_p4_talk_now_fit_and_state.sql",
    sha256: "043c59c4a433f8a6cf3ea803082f59598a3b35346a56bb7a824b3ba0a5df2022",
    sequence: 140,
  },
  {
    key: "models",
    id: "MIG-P4-5",
    what: "Model S",
    file: "20261221050000_dev_001_p4_model_s.sql",
    sha256: "8d0acea727431e28aa442c15c340fcfc252867b79dfced3744d4ef1cef135275",
    sequence: 141,
  },
  {
    key: "notices",
    id: "MIG-P4-6",
    what: "reminders, the payment review notice and the payment review safeguards",
    file: "20261221060000_dev_001_p4_reminders_and_payment_review.sql",
    sha256: "dc93f5699521b3b6196f586babedd742568dfe4b59aaad6fcff0da4c68c7da83",
    sequence: 142,
  },
  {
    key: "publish",
    id: "MIG-P4-7",
    what: "the availability publish set",
    file: "20261221070000_dev_001_p4_availability_publish_set.sql",
    sha256: "61078fae660d2d740f8ab829f9d978c271eebe43a056da368081a87fd416df63",
    sequence: 143,
  },
  {
    key: "completion",
    id: "MIG-P4-8",
    what: "the P4 completion (calendar, confirmation lock and deadline, email switch, not-sent reason)",
    file: "20261221080000_dev_001_p4_completion.sql",
    sha256: "d3849f3b4c117262f7b3dfcc3eb2b8955b68f4d997d51de7cf812db486e7fdda",
    sequence: 144,
  },
]);
// DEV-001 release 6 staging fixes, phase P2 (consultation timing, joining and
// ending): each migration's bytes and register sequence, in order.
const P2_MIGRATIONS = Object.freeze([
  {
    key: "foundation",
    id: "MIG-P2-1",
    what: "consultation timing foundation (the reference facts and the five keys)",
    file: "20261222010000_dev_001_p2_consultation_timing_foundation.sql",
    sha256: "9ecd8d79bec08149d5c3722331f36d5d7f1ef11e90e5e0c1334fec85db3f78e0",
    sequence: 145,
  },
  {
    key: "engine",
    id: "MIG-P2-2",
    what: "consultation timing engine",
    file: "20261222020000_dev_001_p2_consultation_timing_engine.sql",
    sha256: "5787607e7dc1dca60df1eb642babc72393237c87060c5c78ed00c793c4c520ab",
    sequence: 146,
  },
  {
    key: "joining",
    id: "MIG-P2-3",
    what: "joining commands",
    file: "20261222030000_dev_001_p2_consultation_joining_commands.sql",
    sha256: "72bc6bbc08d8aecd888b60fde640c3990d8d3b15441619254b49cf7dd12ea4a7",
    sequence: 147,
  },
  {
    key: "ending",
    id: "MIG-P2-4",
    what: "ending commands",
    file: "20261222040000_dev_001_p2_consultation_ending.sql",
    sha256: "67a8cf62c26e0d1999c32f8c89cf85b3329c06bf17730e74f5040e725f164424",
    sequence: 148,
  },
  {
    key: "reads",
    id: "MIG-P2-5",
    what: "timing reads and notifications",
    file: "20261222050000_dev_001_p2_consultation_timing_reads_notifications.sql",
    sha256: "984173670db9fbdc4f3bb441f0d338d85eef723545d1db9d70b63862ed0e4115",
    sequence: 149,
  },
]);
const BOOKING_DB = "rosuno_dev001_release6_staging_fixes_booking";
const PROGRAM_WORK_ITEM = "WI-P2-DEV-001-ENGINEERING-PROGRAM";
const PROGRAM_DECISION = "DEC-20261125-DEV-001-ENGINEERING-PROGRAM";

const POLICY_ORDER = Object.freeze([
  "eligibility:jurisdiction",
  "fee:jurisdiction",
  "fee:platform",
  "payment_flow:jurisdiction",
  // The payment policy every booking's payment selects (listed since the
  // payment policy row fix of this pass).
  "payment:jurisdiction",
  "scheduling:jurisdiction",
  "bookability:platform",
  "referral:jurisdiction",
  "cancellation:jurisdiction",
  "refund:jurisdiction",
  "practice_area_request:jurisdiction",
  "practice_area_request:platform",
  "profile_photo:platform",
  "complaint:jurisdiction",
  "engagement:jurisdiction",
]);

const report = {
  proof:
    "DEV-001 release 6 staging fixes: staff policy selection as the marketplace resolves it, disposable local PostgreSQL proof",
  migrations: {},
  checks: [],
  cluster: {},
};
let state = null;
const started = Date.now();
const world = {};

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
  const text = typeof value === "string" ? value : JSON.stringify(value);
  return `'${text.replaceAll("'", "''")}'`;
}

function sessionLines(role, sub, { aal = "aal1", claims = {} } = {}) {
  const lines = [`set local role ${role};`];
  if (sub !== null) {
    lines.push(
      `select set_config('request.jwt.claim.sub', ${lit(sub)}, true) is not null;`,
      `select set_config('request.jwt.claims', ${lit(JSON.stringify({ sub, role, aal, ...claims }))}, true) is not null;`,
    );
  }
  return lines;
}

// One statement as a request, in its own transaction (rolled back: these are
// reads): the last output line, or "ERROR <sqlstate>".
function as(role, sub, statement, options = {}) {
  const result = psql(
    [
      "begin;",
      ...sessionLines(role, sub, options),
      statement,
      options.commit ? "commit;" : "rollback;",
      "",
    ].join("\n"),
    options.db ?? DB,
  );
  if (result.status === 0) {
    const lines = result.stdout.trim().split("\n");
    return lines[lines.length - 1];
  }
  return `ERROR ${sqlstateOf(result.stderr)}`;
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
    path.join(os.tmpdir(), "rosuno-dev-001-release6-staging-fixes-proof-"),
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

function applyFile(file, db = DB) {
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
  assert.equal(result.status, 0, `${file}: ${result.stderr}`);
  return [...result.stderr.matchAll(/NOTICE:\s+(.*)/g)].map((m) => m[1]);
}

// The migration's order and registration.
function checkRegistration(files) {
  const read = (file) =>
    JSON.parse(fs.readFileSync(path.join(REPOSITORY_ROOT, file), "utf8"));
  const registered = read(
    "governance/migrations/reviewed-migrations.json",
  ).migrations;
  const program = read("governance/work-items/index.json").work_items.find(
    (item) => item.work_item_id === PROGRAM_WORK_ITEM,
  );
  const decisions = read("governance/decision-log.json").decisions;
  const at = files.indexOf(OWN);
  assert.ok(at > 0, `${OWN} is present`);
  assert.equal(files[at - 1], PREVIOUS_MIGRATION);
  const id = OWN.replace(/\.sql$/, "");
  const before = registered.find(
    (m) => m.migration_id === PREVIOUS_MIGRATION.replace(/\.sql$/, ""),
  );
  const row = registered.find(
    (m) => m.artifact_path === `supabase/migrations/${OWN}`,
  );
  assert.ok(row, `${OWN} is registered`);
  assert.equal(row.migration_id, id);
  assert.equal(row.migration_kind, "product");
  assert.equal(row.sequence, before.sequence + 1);
  assert.equal(row.sequence, OWN_SEQUENCE);
  assert.deepEqual(row.depends_on, [PREVIOUS_MIGRATION.replace(/\.sql$/, "")]);
  assert.ok(row.work_item_refs.includes(PROGRAM_WORK_ITEM));
  assert.ok(row.decision_refs.includes(PROGRAM_DECISION));
  for (const decision of OWN_DECISIONS) {
    assert.ok(row.decision_refs.includes(decision), decision);
    assert.ok(
      decisions.some((d) => d.decision_id === decision),
      decision,
    );
    assert.ok(program.decision_refs.includes(decision), decision);
  }
  assert.ok(typeof row.rollback_plan === "string" && row.rollback_plan);
  assert.ok(program.migration_refs.includes(id), `${id} is a Program ref`);
  // A later migration needs its register entry, not an edit of this proof.
  assertTailThenRegistered(files.slice(at + 1), [], OWN);
  return {
    sequence: row.sequence,
    lifecycle: assertRegisteredLifecycle(row),
    later: files.slice(at + 1),
  };
}

// A later migration of this pass: its place, identity, sequence, dependency,
// Program references and a valid lifecycle.
function checkLaterRegistration(files, file, sequence) {
  const read = (name) =>
    JSON.parse(fs.readFileSync(path.join(REPOSITORY_ROOT, name), "utf8"));
  const registered = read(
    "governance/migrations/reviewed-migrations.json",
  ).migrations;
  const program = read("governance/work-items/index.json").work_items.find(
    (item) => item.work_item_id === PROGRAM_WORK_ITEM,
  );
  const at = files.indexOf(file);
  assert.ok(at > 0, `${file} is present`);
  const previous = files[at - 1].replace(/\.sql$/, "");
  const id = file.replace(/\.sql$/, "");
  const row = registered.find(
    (m) => m.artifact_path === `supabase/migrations/${file}`,
  );
  assert.ok(row, `${file} is registered`);
  assert.equal(row.migration_id, id);
  assert.equal(row.migration_kind, "product");
  assert.equal(row.sequence, sequence);
  assert.equal(
    row.sequence,
    registered.find((m) => m.migration_id === previous).sequence + 1,
  );
  assert.deepEqual(row.depends_on, [previous]);
  assert.ok(row.work_item_refs.includes(PROGRAM_WORK_ITEM));
  assert.ok(row.decision_refs.includes(PROGRAM_DECISION));
  assert.ok(typeof row.rollback_plan === "string" && row.rollback_plan);
  assert.ok(program.migration_refs.includes(id), `${id} is a Program ref`);
  return { sequence: row.sequence, lifecycle: assertRegisteredLifecycle(row) };
}

// ---------------------------------------------------------------------------
// Checks
// ---------------------------------------------------------------------------

let failed = false;

async function check(name, body) {
  try {
    const detail = await body();
    report.checks.push({ name, result: "PASS", ...(detail ? { detail } : {}) });
  } catch (error) {
    failed = true;
    report.checks.push({
      name,
      result: "FAIL",
      error: String(error?.stack ?? error),
    });
  }
}

// ---------------------------------------------------------------------------
// The synthetic world
// ---------------------------------------------------------------------------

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

function jurisdictionOf(code) {
  const id = sql(`select id from public.jurisdictions where code = '${code}';`);
  assert.match(id, /^[0-9a-f-]{36}$/, code);
  return id;
}

function modeFor(jurisdiction, code) {
  const id = uid();
  sql(
    `insert into public.regulatory_modes (id, code, name, status) values ('${id}', '${code}', 'Synthetic ${code}', 'synthetic');
     insert into public.jurisdiction_regulatory_modes (jurisdiction_id, regulatory_mode_id, active_from, approval_status)
     values ('${jurisdiction}', '${id}', now() - interval '1 day', 'synthetic');`,
  );
  return id;
}

// A development-only draft version in force now (synthetic parameters).
function version(type, jurisdiction, mode, db = DB) {
  const id = uid();
  sql(
    `insert into public.policy_versions (id, policy_type_code, jurisdiction_id, regulatory_mode_id, version_label, parameters, status, effective_from, development_only)
     values ('${id}', '${type}', ${lit(jurisdiction)}, ${lit(mode)}, 'synthetic-${type}-staging-fixes', '{"schema": "synthetic"}'::jsonb, 'draft', now() - interval '1 hour', true);`,
    db,
  );
  return id;
}

function seed() {
  world.staff = staffMember([
    "manage_jurisdiction_configuration",
    "manage_policy_configuration",
  ]);
  world.config = staffMember(["manage_jurisdiction_configuration"]);
  world.AZ = jurisdictionOf("AZ");
  world.NM = jurisdictionOf("NM");
  world.UT = jurisdictionOf("UT");
  world.modeAZ = modeFor(world.AZ, "DEV_AZ_SYNTHETIC");
  modeFor(world.UT, "DEV_UT_SYNTHETIC_ONE");
  modeFor(world.UT, "DEV_UT_SYNTHETIC_TWO");
  world.v = {};
  for (const type of ["eligibility", "fee", "scheduling", "referral"]) {
    world.v[type] = version(type, world.AZ, null);
  }
  for (const type of [
    "payment_flow",
    "payment",
    "engagement",
    "cancellation",
    "refund",
  ]) {
    world.v[type] = version(type, world.AZ, world.modeAZ);
  }
  // Bookability: the jurisdiction-neutral version every runtime reader uses,
  // and a jurisdiction-scoped one no runtime reader selects.
  world.v.bookabilityPlatform = version("bookability", null, null);
  world.v.bookabilityAZ = version("bookability", world.AZ, null);
  // New Mexico: a payment flow version with no mode, while no mode is active
  // there (the marketplace refuses: regulatory_mode_unavailable).
  world.v.paymentNM = version("payment_flow", world.NM, null);
}

const management = (account, jurisdiction, aal = "aal2") =>
  JSON.parse(
    as(
      "authenticated",
      account.auth,
      `select coalesce(public.staff_jurisdiction_management('${jurisdiction}')::text, 'null');`,
      { aal },
    ),
  );
const coreCount = (account, jurisdiction) =>
  as(
    "authenticated",
    account.auth,
    `select core_policies_selected from public.staff_jurisdiction_overview() where jurisdiction_id = '${jurisdiction}';`,
    { aal: "aal2" },
  );
const outcomes = (document) =>
  Object.fromEntries(
    document.policies.map((p) => [
      `${p.type_code}:${p.scope}`,
      `${p.outcome}|${p.version_id ?? ""}`,
    ]),
  );

// The runtime's own resolution for one jurisdiction (the payment path).
const runtimeMode = (jurisdiction) =>
  sql(
    `select outcome || '|' || coalesce(regulatory_mode_id::text, '') from public.payment_regulatory_mode('${jurisdiction}', clock_timestamp());`,
  );

function migrate() {
  const files = migrationFiles();
  report.migrations.registration = checkRegistration(files);
  report.migrations.sha256 = sha256(
    fs.readFileSync(path.join(MIGRATIONS, OWN)),
  );
  sql(ROLES, "postgres");
  sql(FIXTURE, "postgres");
  const own = files.indexOf(OWN);
  for (const file of files.slice(0, own)) {
    applyFile(file);
  }
  // A copy with every earlier migration and no environment yet: recorded as
  // production further down.
  sql(`create database ${PRODUCTION_DB} template ${DB};`, "postgres");
  // M1: a copy for the booking world (its own policies and attorney).
  sql(`create database ${BOOKING_DB} template ${DB};`, "postgres");
  migrateBooking(files, own);
  sql("select public.record_deployment_environment('development', null);");
  seed();
  world.before = {
    AZ: management(world.staff, world.AZ),
    NM: management(world.staff, world.NM),
    countAZ: coreCount(world.staff, world.AZ),
  };
  report.migrations.notices = applyFile(OWN);
  for (const file of files.slice(own + 1)) {
    const notices = applyFile(file);
    if (file === SEARCH) {
      report.migrations.search = {
        registration: checkLaterRegistration(files, SEARCH, SEARCH_SEQUENCE),
        sha256: sha256(fs.readFileSync(path.join(MIGRATIONS, SEARCH))),
        notices,
      };
    }
    if (file === BATCHED) {
      report.migrations.batched = {
        registration: checkLaterRegistration(files, BATCHED, BATCHED_SEQUENCE),
        sha256: sha256(fs.readFileSync(path.join(MIGRATIONS, BATCHED))),
        notices,
      };
    }
  }
  report.migrations.applied = files.length;
}

async function checks() {
  await check(
    "MIG-1 the migration follows the public read rate limits migration, its bytes are the pinned bytes, it is registered (sequence 123, the Program work item and decision, DEC-20261205-REFERENCE-CATALOGS, a valid lifecycle), every later migration is registered, and it applies without notices",
    () => {
      assert.equal(report.migrations.sha256, OWN_SHA256);
      assert.deepEqual(report.migrations.notices, []);
      return report.migrations.registration;
    },
  );
  await check(
    "DEF-1 before the migration (the defect): the Arizona versions bound to its active mode read no_applicable_policy (payment flow, engagement, cancellation, refund), bookability is asked per jurisdiction, and the core count stops at 5; New Mexico's mode-less payment flow reads selected although no mode is active there",
    () => {
      const before = outcomes(world.before.AZ);
      for (const type of [
        "payment_flow",
        "engagement",
        "cancellation",
        "refund",
      ]) {
        assert.equal(
          before[`${type}:jurisdiction`],
          "no_applicable_policy|",
          type,
        );
      }
      assert.equal(
        before["bookability:jurisdiction"],
        `selected|${world.v.bookabilityAZ}`,
      );
      assert.equal(world.before.countAZ, "5");
      assert.equal(
        outcomes(world.before.NM)["payment_flow:jurisdiction"],
        `selected|${world.v.paymentNM}`,
      );
    },
  );
  await check(
    "SEL-1 after it, Arizona's mode-bound policies (the payment flow, the payment policy now listed right after it, engagement, cancellation and refund) are answered for its one active Regulatory Mode (the mode payment_regulatory_mode resolves), bookability is the platform-wide version with scope platform, every other policy is as before, and the overview counts 6 of 6",
    () => {
      assert.equal(runtimeMode(world.AZ), `selected|${world.modeAZ}`);
      const doc = management(world.staff, world.AZ);
      assert.deepEqual(
        doc.policies.map((p) => `${p.type_code}:${p.scope}`),
        POLICY_ORDER,
      );
      const after = outcomes(doc);
      for (const type of [
        "payment_flow",
        "payment",
        "engagement",
        "cancellation",
        "refund",
      ]) {
        assert.equal(
          after[`${type}:jurisdiction`],
          `selected|${world.v[type]}`,
          type,
        );
      }
      for (const type of ["eligibility", "fee", "scheduling", "referral"]) {
        assert.equal(
          after[`${type}:jurisdiction`],
          `selected|${world.v[type]}`,
          type,
        );
      }
      assert.equal(
        after["bookability:platform"],
        `selected|${world.v.bookabilityPlatform}`,
      );
      const bookability = doc.policies.find(
        (p) => p.type_code === "bookability",
      );
      assert.equal(bookability.readable, true);
      assert.equal(bookability.development_only, true);
      assert.equal(coreCount(world.staff, world.AZ), "6");
      // A holder of the configuration capability alone sees the outcomes,
      // never the versions.
      const plain = management(world.config, world.AZ);
      assert.equal(outcomes(plain)["payment_flow:jurisdiction"], "selected|");
      assert.equal(coreCount(world.config, world.AZ), "6");
    },
  );
  await check(
    "SEL-2 with no active mode the mode-bound policies answer regulatory_mode_unavailable (New Mexico's mode-less payment flow is no longer shown as decided, as the marketplace refuses it), and with two active modes regulatory_mode_conflict (Utah); the core count drops accordingly",
    () => {
      assert.equal(runtimeMode(world.NM), "regulatory_mode_unavailable|");
      assert.equal(runtimeMode(world.UT), "regulatory_mode_conflict|");
      const nm = outcomes(management(world.staff, world.NM));
      const ut = outcomes(management(world.staff, world.UT));
      for (const type of [
        "payment_flow",
        "payment",
        "engagement",
        "cancellation",
        "refund",
      ]) {
        assert.equal(
          nm[`${type}:jurisdiction`],
          "regulatory_mode_unavailable|",
        );
        assert.equal(ut[`${type}:jurisdiction`], "regulatory_mode_conflict|");
      }
      // Both still read the platform-wide bookability version.
      assert.equal(
        nm["bookability:platform"],
        `selected|${world.v.bookabilityPlatform}`,
      );
      assert.equal(coreCount(world.staff, world.NM), "1");
      assert.equal(coreCount(world.staff, world.UT), "1");
    },
  );
  await check(
    "SEC-1 the helper stays security invoker, stable, with the pinned search_path and executable by no API role; the management read stays security definer, stable, pinned, executable by authenticated only; it answers null at aal1 and for a non-staff account",
    () => {
      const attrs = (fn) =>
        sql(
          `select prosecdef::text || ':' || provolatile::text || ':' || array_to_string(proconfig, ';') || ':' || proowner::regrole::text || ':' || coalesce(array_to_string(proacl, ';'), '') from pg_proc where oid = 'public.${fn}'::regprocedure;`,
        );
      assert.equal(
        attrs("staff_policy_selection(text, uuid)"),
        "false:s:search_path=pg_catalog, pg_temp:postgres:postgres=X/postgres",
      );
      assert.equal(
        attrs("staff_jurisdiction_management(uuid)"),
        "true:s:search_path=pg_catalog, pg_temp:postgres:postgres=X/postgres;authenticated=X/postgres",
      );
      for (const role of ["anon", "authenticated", "service_role"]) {
        assert.equal(
          sql(
            `select has_function_privilege('${role}', 'public.staff_policy_selection(text, uuid)', 'execute');`,
          ),
          "f",
          role,
        );
      }
      assert.equal(management(world.staff, world.AZ, "aal1"), null);
      assert.equal(management(newAccount(), world.AZ), null);
    },
  );
  await check(
    "GATE-1 the launch gate does not read the staff selection: only the overview and the management read call staff_policy_selection, and launch_gates_passed, staff_grant_launch_authorization and staff_change_jurisdiction_lifecycle read neither it nor the policy selector",
    () => {
      assert.equal(
        sql(
          "select string_agg(proname, ',' order by proname) from pg_proc where pronamespace = 'public'::regnamespace and prosrc like '%staff_policy_selection(%' and proname <> 'staff_policy_selection';",
        ),
        "staff_jurisdiction_management,staff_jurisdiction_overview",
      );
      for (const fn of [
        "launch_gates_passed",
        "staff_grant_launch_authorization",
        "staff_change_jurisdiction_lifecycle",
      ]) {
        assert.equal(
          sql(
            `select count(*) from pg_proc where pronamespace = 'public'::regnamespace and proname = '${fn}' and (prosrc like '%policy_select%' or prosrc like '%staff_policy_selection%' or prosrc like '%policy_versions%');`,
          ),
          "0",
          fn,
        );
      }
    },
  );
  await check(
    "PROD-1 in a database recorded as production the helper never selects a development-only version (a stray one planted with triggers bypassed): the mode-bound payment flow, the jurisdiction policies and the platform bookability all answer no_applicable_policy",
    () => {
      applyFile(OWN, PRODUCTION_DB);
      for (const file of report.migrations.registration.later) {
        applyFile(file, PRODUCTION_DB);
      }
      sql(
        "select public.record_deployment_environment('production', 'abcdefghijklmnopqrst');",
        PRODUCTION_DB,
      );
      const az = sql(
        "select id from public.jurisdictions where code = 'AZ';",
        PRODUCTION_DB,
      );
      const mode = uid();
      sql(
        `insert into public.regulatory_modes (id, code, name, status) values ('${mode}', 'DEV_AZ_SYNTHETIC', 'Synthetic', 'synthetic');
         insert into public.jurisdiction_regulatory_modes (jurisdiction_id, regulatory_mode_id, active_from, approval_status)
         values ('${az}', '${mode}', now() - interval '1 day', 'synthetic');
         set session_replication_role = replica;
         insert into public.policy_versions (id, policy_type_code, jurisdiction_id, regulatory_mode_id, version_label, parameters, status, effective_from, development_only)
         values (gen_random_uuid(), 'payment_flow', '${az}', '${mode}', 'stray', '{}'::jsonb, 'draft', now() - interval '1 hour', true),
                (gen_random_uuid(), 'eligibility', '${az}', null, 'stray', '{}'::jsonb, 'draft', now() - interval '1 hour', true),
                (gen_random_uuid(), 'bookability', null, null, 'stray', '{}'::jsonb, 'draft', now() - interval '1 hour', true);
         set session_replication_role = origin;`,
        PRODUCTION_DB,
      );
      assert.equal(
        sql(
          "select environment_class from public.deployment_environment;",
          PRODUCTION_DB,
        ),
        "production",
      );
      for (const type of ["payment_flow", "eligibility", "bookability"]) {
        assert.equal(
          sql(
            `select outcome || '|' || coalesce(policy_version_id::text, '') from public.staff_policy_selection('${type}', '${az}');`,
            PRODUCTION_DB,
          ),
          "no_applicable_policy|",
          type,
        );
      }
    },
  );
}

// ---------------------------------------------------------------------------
// M1: the booking world (BOOKING_DB; synthetic values only)
// ---------------------------------------------------------------------------

const B = (script) => sql(script, BOOKING_DB);
const booking = { ordinals: new Map(), requests: {}, p4: {}, p2: {} };

function bookingAccount() {
  const auth = uid();
  const user = uid();
  B(
    `insert into auth.users (id) values ('${auth}');
     insert into public.users (id, auth_user_id, account_state) values ('${user}', '${auth}', 'active');
     ${ENROLLED(user)}`,
  );
  return { auth, user };
}

function bookingPolicy(type, jurisdiction, parameters, mode = null) {
  B(
    `insert into public.policy_versions (id, policy_type_code, jurisdiction_id, regulatory_mode_id, version_label, parameters, status, effective_from, development_only)
     values ('${uid()}', ${lit(type)}, ${lit(jurisdiction)}, ${lit(mode)}, ${lit(`synthetic-${type}-${uid().slice(0, 8)}`)}, ${lit(parameters)}::jsonb, 'draft', now() - interval '1 hour', true);`,
  );
}

const COMPONENT = (basis, fixed = 0, minimum = null, maximum = null) => ({
  basis_points: basis,
  fixed_minor: fixed,
  minimum_minor: minimum,
  maximum_minor: maximum,
});

// Two jurisdictions: in S the slot start binds the Hold (a long Hold window),
// in H the Hold window does (ten minutes). The scheduled response window is
// three hours in both; the quote stays valid for four hours.
const BOOKING_JURISDICTIONS = Object.freeze({
  S: { code: "SYN_M1_S", hold: 14400 },
  H: { code: "SYN_M1_H", hold: 600 },
});
const PRE_SLOT_SECONDS = 300;
const SCHEDULED_WINDOW_SECONDS = 10800;
const INSTANT_WINDOW_SECONDS = 120;
const BOOKING_ELIGIBILITY = Object.freeze({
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
const BOOKING_FEE = Object.freeze({
  currency_code: "XTS",
  quote_validity_seconds: 14400,
  listed_price_minimum_minor: 1000,
  listed_price_maximum_minor: 100000,
  rounding: "half_up",
  platform_fee: COMPONENT(1000),
  client_fee: COMPONENT(250, 50, 100, 2000),
  other_required_fee: COMPONENT(100),
});

// P4 completion (fixture robustness): the synthetic attorneys' availability
// zone, a whole-hour offset from UTC chosen when the proof starts so that
// local midnight, where one day's availability window ends and the next
// begins, falls about twelve hours from now. A Talk Now Request (now to now
// plus its length) or a slot starting near now is then inside one window
// whatever the hour the proof runs (with 'UTC' such fixtures crossed
// midnight shortly before 24:00 UTC and were refused as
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
// Its offset from UTC in milliseconds (Etc/GMT-5 is five hours ahead).
const AVAILABILITY_OFFSET_MS =
  AVAILABILITY_ZONE === "UTC"
    ? 0
    : -Number(AVAILABILITY_ZONE.slice("Etc/GMT".length)) * 3600000;

function seedBooking() {
  booking.staff = bookingAccount();
  B("select public.record_deployment_environment('development', null);");
  const mode = uid();
  B(
    `insert into public.regulatory_modes (id, code, name, status) values ('${mode}', 'SYN_M1_MARKETPLACE', 'Synthetic marketplace', 'synthetic');`,
  );
  booking.mode = mode;
  bookingPolicy("bookability", null, { presence_window_seconds: 600 });
  bookingPolicy("fee", null, {
    permitted_durations_minutes: [30, 60],
    permitted_modalities: ["synthetic_video"],
  });
  booking.J = {};
  for (const [key, spec] of Object.entries(BOOKING_JURISDICTIONS)) {
    const id = uid();
    B(
      `insert into public.jurisdictions (id, code, name, region_type, lifecycle_state) values ('${id}', '${spec.code}', 'Synthetic ${spec.code}', 'synthetic', 'unsupported');`,
    );
    booking.J[key] = id;
    bookingPolicy("eligibility", id, BOOKING_ELIGIBILITY);
    bookingPolicy("scheduling", id, {
      hold_response_window_seconds: spec.hold,
      hold_pre_slot_interval_seconds: PRE_SLOT_SECONDS,
      pending_hold_cap: 500,
      minimum_notice_seconds: 600,
      instant_request_response_window_seconds: INSTANT_WINDOW_SECONDS,
      scheduled_request_response_window_seconds: SCHEDULED_WINDOW_SECONDS,
    });
    bookingPolicy("referral", id, { outcome_codes: ["synthetic_closed"] });
    bookingPolicy("fee", id, BOOKING_FEE);
    B(
      `insert into public.jurisdiction_regulatory_modes (jurisdiction_id, regulatory_mode_id, active_from, approval_status) values ('${id}', '${mode}', now() - interval '1 day', 'synthetic');`,
    );
    const flow = {
      authorization: "before_attorney_decision",
      capture: "at_attorney_acceptance",
    };
    bookingPolicy("payment_flow", id, { instant: flow, scheduled: flow }, mode);
    for (const type of ["payment", "engagement", "cancellation", "refund"]) {
      bookingPolicy(type, id, {}, mode);
    }
  }
  // One live attorney, licensed in both, available all day every day
  // (AVAILABILITY_ZONE),
  // with Talk Now on and one 30-minute video offer.
  const account = bookingAccount();
  const profile = uid();
  B(
    `insert into public.attorney_profiles (id, user_id, profile_state, display_name, years_experience) values ('${profile}', '${account.user}', 'approved', 'Mia Synthetic', 7);
     insert into public.attorney_marketplace_listings (attorney_id, listing_state, changed_at) values ('${profile}', 'live', statement_timestamp());`,
  );
  let n = 0;
  for (const jurisdiction of Object.values(booking.J)) {
    n += 1;
    const licence = uid();
    const evidence = uid();
    B(
      `insert into public.licenses (id, attorney_id, jurisdiction_id, license_number, reported_status) values ('${licence}', '${profile}', '${jurisdiction}', 'SYN-M1-LIC-${n}', 'synthetic-active');
       insert into public.verification_evidence (id, jurisdiction_id, source_type, source_reference, retrieved_at, retrieved_by_user_id, evidence_summary, verification_method, discrepancy_flag)
         values ('${evidence}', '${jurisdiction}', 'synthetic register', 'synthetic entry', now() - interval '1 hour', '${booking.staff.user}', 'synthetic evidence', 'synthetic lookup', false);
       insert into public.verification_evidence_subjects (verification_evidence_id, license_id) values ('${evidence}', '${licence}');`,
    );
  }
  for (let weekday = 1; weekday <= 7; weekday += 1) {
    B(
      `insert into public.availability_rules (attorney_id, rule_kind, timezone_name, weekday, local_start_time, local_end_time, effective_from, active)
       values ('${profile}', 'recurring', ${lit(AVAILABILITY_ZONE)}, ${weekday}, '00:00', '24:00', current_date - 7, true);`,
    );
  }
  const session = uid();
  B(
    `insert into public.application_sessions (id, user_id, auth_session_reference, started_at, expires_at) values ('${session}', '${account.user}', '${sha256(session)}', now() - interval '1 hour', now() + interval '3 hours');
     insert into public.instant_availability_intents (attorney_id, application_session_id, enabled_at, expires_at)
       values ('${profile}', '${session}', now(), now() + interval '2 hours');
     insert into public.attorney_consultation_offers (attorney_id, modality, duration_minutes, listed_price_minor, currency_code) values ('${profile}', 'synthetic_video', 30, 5000, 'XTS');`,
  );
  // D-B: the attorney is approved for one practice area in both
  // jurisdictions; another area is offered on Rosuno, not by this attorney.
  booking.area = uid();
  booking.otherArea = uid();
  booking.questionSet = uid();
  B(
    `insert into public.practice_areas (id, code, name, active) values ('${booking.area}', 'SYN_DB_MATCH', 'Synthetic matched area', true), ('${booking.otherArea}', 'SYN_DB_OTHER', 'Synthetic other area', true);
     insert into public.intake_question_sets (id, version_key, definition, published_at) values ('${booking.questionSet}', 'synthetic-db-v1', '{"schema": "synthetic"}'::jsonb, now() - interval '2 days');`,
  );
  for (const jurisdiction of Object.values(booking.J)) {
    B(
      `insert into public.practice_area_authorisations (attorney_id, jurisdiction_id, practice_area_id, status, requested_at, decided_at, effective_from) values ('${profile}', '${jurisdiction}', '${booking.area}', 'authorised', now() - interval '2 days', now() - interval '1 day', now() - interval '1 day');`,
    );
  }
  booking.attorney = profile;
  // Talk Now: the attorney's account and the session that turned it on.
  booking.attorneyAccount = account;
  booking.sessionA = session;
}

function bookingReferral(client, jurisdiction, requestPath) {
  const referral = uid();
  const evaluation = uid();
  const ordinal = (booking.ordinals.get(client.intake) ?? 0) + 1;
  booking.ordinals.set(client.intake, ordinal);
  const basis =
    requestPath === "scheduled"
      ? `'{"request_path": "scheduled"}'::jsonb`
      : "null";
  const presence = requestPath === "instant" ? "true" : "null";
  const lawyer = booking.attorney;
  B(
    `begin;
     insert into public.referrals (id, intake_id, attorney_id, jurisdiction_id, attempt_ordinal, allocation_method) values ('${referral}', '${client.intake}', '${lawyer}', '${jurisdiction}', ${ordinal}, 'client_selected');
     insert into public.eligibility_evaluations (id, attorney_id, jurisdiction_id, context_type, context_id, evaluated_at, policy_references, result, factor_results, evidence_references, as_of) values ('${evaluation}', '${lawyer}', '${jurisdiction}', 'jurisdiction', null, now(), '[]'::jsonb, 'eligible', '[]'::jsonb, '{}'::jsonb, now());
     insert into public.referral_eligible_pool_entries (referral_id, attorney_id, eligibility_evaluation_id, eligible_as_of) values ('${referral}', '${lawyer}', '${evaluation}', now());
     insert into public.referral_presentations (referral_id, attorney_id, display_position, client_filter_context, narrowing_actor, shown_at) values ('${referral}', '${lawyer}', 1, null, 'platform', now());
     insert into public.bookability_evaluations (attorney_id, eligibility_evaluation_id, context_type, context_id, evaluated_at, as_of, modality, presence_observed, availability_basis, constraint_results, result) values ('${lawyer}', '${evaluation}', 'referral', '${referral}', now(), now(), 'unselected', ${presence}, ${basis}, '[]'::jsonb, 'bookable');
     commit;`,
  );
  return referral;
}

// A slot starting 35 to 65 minutes from now (plus the offset), on a half
// hour: with an offset of at most 90 minutes its start less the pre-slot
// interval always comes before the three-hour response window.
// The half hour is read once, so the slots never overlap.
function soonSlot(offsetMinutes = 0) {
  const half = 30 * 60000;
  booking.base ??= Math.ceil((Date.now() + 35 * 60000) / half) * half;
  return new Date(booking.base + offsetMinutes * 60000).toISOString();
}

// D-B: a new client with one submitted legal matter whose one saved version
// names the practice area given (null: "not sure"; undefined: no saved
// version at all).
function bookingClient(area) {
  const account = bookingAccount();
  const client = uid();
  const intake = uid();
  B(
    `insert into public.client_profiles (id, user_id) values ('${client}', '${account.user}');
     insert into public.intakes (id, client_id, state) values ('${intake}', '${client}', 'submitted');`,
  );
  if (area !== undefined) {
    B(
      `insert into public.intake_revisions (intake_id, revision_number, question_set_id, practice_area_id, description, structured_answers)
         values ('${intake}', 1, '${booking.questionSet}', ${lit(area)}, 'Synthetic description', '{}'::jsonb);`,
    );
  }
  return { ...account, client, intake };
}

// request_create by the client for a new Referral (committed): its line.
function requestLine(client, key, requestPath, slot = null) {
  const referral = bookingReferral(client, booking.J[key], requestPath);
  return as(
    "authenticated",
    client.auth,
    `select outcome || '|' || coalesce(request_id::text, '') || '|' || coalesce(problem, '') from public.request_create(${lit(referral)}, ${lit(requestPath)}, 'synthetic_video', 30, ${slot === null ? "null" : `${lit(slot)}::timestamptz`}, null::text);`,
    { db: BOOKING_DB, commit: true },
  );
}

// A real Request through request_create by a new client (committed), with a
// legal matter in the attorney's approved practice area.
function bookingRequest(key, requestPath, slot = null) {
  const client = bookingClient(booking.area);
  const account = { auth: client.auth, user: client.user };
  const line = requestLine(client, key, requestPath, slot);
  const [outcome, request] = line.split("|");
  assert.equal(outcome, "created", `request_create: ${line}`);
  return bookedBy(
    account,
    B(
      `select json_build_object('id', r.id, 'state', r.state, 'created_at', r.created_at, 'response_deadline_at', r.response_deadline_at, 'hold_expires_at', h.expires_at, 'slot', ${slot === null ? "null" : `${lit(slot)}::timestamptz`})::text
       from public.consultation_requests as r left join public.slot_holds as h on h.consultation_request_id = r.id where r.id = '${request}';`,
    ),
  );
}

// D-A: the Request's row with the client account that made it (not
// enumerable, so the row compares as before).
function bookedBy(account, row) {
  const request = JSON.parse(row);
  Object.defineProperty(request, "account", { value: account });
  return request;
}

// --- D-A: provider refunds of a released authorization ----------------------

const payRef = () => `pi_syn${uid().replaceAll("-", "").slice(0, 20)}`;

// The webhook route: one authenticated provider event in the booking world.
function bookingEvent(eventType, observation) {
  booking.events = (booking.events ?? 0) + 1;
  const id = `evt_synthetic_da_${booking.events}_${uid().slice(0, 8)}`;
  const line = as(
    "service_role",
    null,
    `select outcome || '|' || coalesce(processing_state, '') from public.payment_record_provider_event('stripe', ${lit(id)}, ${lit(eventType)}, now(), ${lit(`sha256:${sha256(id)}`)}, ${lit(observation)}::jsonb);`,
    { db: BOOKING_DB, commit: true },
  );
  const [outcome, processing] = line.split("|");
  return { id, outcome, processing, line };
}

// A scheduled Request whose payment the provider authorized (the client's
// authorization, then the provider's authorization event).
function authorizedBooking(offsetMinutes) {
  const request = bookingRequest("S", "scheduled", soonSlot(offsetMinutes));
  const created = as(
    "authenticated",
    request.account.auth,
    `select outcome || '|' || coalesce(payment_transaction_id::text, '') from public.client_authorize_payment(${lit(request.id)});`,
    { db: BOOKING_DB, commit: true },
  );
  const [outcome, payment] = created.split("|");
  assert.equal(outcome, "created", `client_authorize_payment: ${created}`);
  const reference = payRef();
  const total = Number(
    B(
      `select total_client_amount_minor from public.fee_calculations where consultation_request_id = '${request.id}';`,
    ),
  );
  const authorized = bookingEvent("payment_intent.amount_capturable_updated", {
    kind: "authorization_confirmed",
    payment_transaction_id: payment,
    payment_reference: reference,
    amount_minor: total,
    currency_code: "XTS",
  });
  assert.equal(authorized.processing, "applied", authorized.line);
  return { request, payment, reference, total };
}

// The client withdraws the Request: Rosuno releases the authorization
// (release_pending), and the provider confirms the cancellation.
function releasedBooking(offsetMinutes, { confirmed = true } = {}) {
  const p = authorizedBooking(offsetMinutes);
  const withdrawn = as(
    "authenticated",
    p.request.account.auth,
    `select outcome from public.request_withdraw(${lit(p.request.id)});`,
    { db: BOOKING_DB, commit: true },
  );
  assert.equal(withdrawn, "withdrawn", `request_withdraw: ${withdrawn}`);
  if (confirmed) {
    const released = bookingEvent("payment_intent.canceled", {
      kind: "authorization_released",
      payment_reference: p.reference,
    });
    assert.equal(released.processing, "applied", released.line);
  }
  return p;
}

// The provider's own refund record for a cancelled authorization: no Rosuno
// refund request in its metadata. received: the PaymentIntent's amount
// received as the webhook route reads it from the provider (0: never
// captured; null: not reported).
const providerRefund = (
  p,
  eventType = "refund.created",
  amount = p.total,
  received = 0,
) =>
  bookingEvent(eventType, {
    kind: "refund_observed",
    payment_reference: p.reference,
    refund_reference: `re_syn${uid().replaceAll("-", "").slice(0, 20)}`,
    amount_minor: amount,
    currency_code: "XTS",
    provider_status: "succeeded",
    ...(received === null ? {} : { amount_received_minor: received }),
  });

const paymentState = (p) =>
  B(`select state from public.payment_transactions where id = '${p.payment}';`);

const exceptionsOfPayment = (p) =>
  JSON.parse(
    B(
      `select coalesce(json_agg(json_build_array(exception_type, severity) order by detected_at, id), '[]'::json)::text from public.reconciliation_exceptions where canonical_id = '${p.payment}';`,
    ),
  );

function migrateBooking(files, own) {
  for (const file of files.slice(own, files.indexOf(DEADLINE))) {
    applyFile(file, BOOKING_DB);
  }
  seedBooking();
  booking.requests.before = {
    S: bookingRequest("S", "scheduled", soonSlot()),
    H: bookingRequest("H", "scheduled", soonSlot(30)),
    instant: bookingRequest("S", "instant"),
  };
  booking.notices = applyFile(DEADLINE, BOOKING_DB);
  for (const file of files.slice(files.indexOf(DEADLINE) + 1)) {
    if (file === TALK) {
      // The attorney signed in a second time (session B); Talk Now was
      // turned on in session A.
      booking.sessionB = uid();
      B(
        `insert into public.application_sessions (id, user_id, auth_session_reference, started_at, expires_at) values ('${booking.sessionB}', '${booking.attorneyAccount.user}', '${sha256(booking.sessionB)}', now() - interval '10 minutes', now() + interval '3 hours');`,
      );
      booking.talkBefore = talkStatus(booking.sessionB);
      booking.presenceBefore = presence();
    }
    if (file === REFUND) {
      // D-A before the migration (the defect): a released authorization's
      // provider refund opens a critical exception.
      const p = releasedBooking(120);
      booking.refundBefore = {
        refund: providerRefund(p),
        state: paymentState(p),
        exceptions: exceptionsOfPayment(p),
      };
    }
    if (file === RETEST) {
      // r6fix-2 before the migration (the defect): one unrequested refund
      // reported by three provider events opens three exceptions.
      booking.duplicateBefore = repeatedRefund(capturedBooking(780));
    }
    if (file === MATCH) {
      // D-B before the migration (the defect): a legal matter in a practice
      // area the attorney is not approved for is booked.
      booking.matchBefore = requestLine(
        bookingClient(booking.otherArea),
        "S",
        "scheduled",
        soonSlot(480),
      ).split("|")[0];
    }
    const p4 = P4_MIGRATIONS.find((m) => m.file === file);
    if (p4 === P4_MIGRATIONS[0]) {
      // P4: today's (pre-P4) definitions, kept to compare against with every
      // P4 key unset.
      legacySnapshot();
    }
    const p2Migration = P2_MIGRATIONS.find((m) => m.file === file);
    if (p2Migration === P2_MIGRATIONS[0]) {
      // P2: the pre-P2 definitions, kept to compare against with the P2 keys
      // unset.
      p2LegacySnapshot();
    }
    const notices = applyFile(file, BOOKING_DB);
    if (p2Migration !== undefined) {
      booking.p2[p2Migration.key] = {
        notices,
        registration: checkLaterRegistration(files, file, p2Migration.sequence),
        sha256: sha256(fs.readFileSync(path.join(MIGRATIONS, file))),
      };
    }
    if (p4 !== undefined) {
      booking.p4[p4.key] = {
        notices,
        registration: checkLaterRegistration(files, file, p4.sequence),
        sha256: sha256(fs.readFileSync(path.join(MIGRATIONS, file))),
      };
    }
    if (file === ZONE) {
      booking.zone = {
        notices,
        registration: checkLaterRegistration(files, ZONE, ZONE_SEQUENCE),
        sha256: sha256(fs.readFileSync(path.join(MIGRATIONS, ZONE))),
      };
    }
    if (file === MATCH) {
      booking.match = {
        notices,
        registration: checkLaterRegistration(files, MATCH, MATCH_SEQUENCE),
        sha256: sha256(fs.readFileSync(path.join(MIGRATIONS, MATCH))),
      };
    }
    if (file === NOTIFY) {
      booking.notify = {
        notices,
        registration: checkLaterRegistration(files, NOTIFY, NOTIFY_SEQUENCE),
        sha256: sha256(fs.readFileSync(path.join(MIGRATIONS, NOTIFY))),
      };
    }
    if (file === REFUND) {
      booking.refund = {
        notices,
        registration: checkLaterRegistration(files, REFUND, REFUND_SEQUENCE),
        sha256: sha256(fs.readFileSync(path.join(MIGRATIONS, REFUND))),
      };
    }
    if (file === TALK) {
      booking.talk = {
        notices,
        registration: checkLaterRegistration(files, TALK, TALK_SEQUENCE),
        sha256: sha256(fs.readFileSync(path.join(MIGRATIONS, TALK))),
      };
    }
    for (const [name, own, sequence] of [
      ["life", LIFE, LIFE_SEQUENCE],
      ["sched", SCHED, SCHED_SEQUENCE],
      ["cons", CONS, CONS_SEQUENCE],
      ["retest", RETEST, RETEST_SEQUENCE],
    ]) {
      if (file === own) {
        booking[name] = {
          notices,
          registration: checkLaterRegistration(files, own, sequence),
          sha256: sha256(fs.readFileSync(path.join(MIGRATIONS, own))),
        };
      }
    }
    if (file === TYPED) {
      booking.typed = {
        notices,
        registration: checkLaterRegistration(files, TYPED, TYPED_SEQUENCE),
        sha256: sha256(fs.readFileSync(path.join(MIGRATIONS, TYPED))),
      };
    }
  }
  booking.registration = checkLaterRegistration(
    files,
    DEADLINE,
    DEADLINE_SEQUENCE,
  );
  booking.sha256 = sha256(fs.readFileSync(path.join(MIGRATIONS, DEADLINE)));
  // CORRECTIONS-SPEC item 21 (20261220110000): one Talk Now at a time per
  // attorney, so each Talk Now made here is withdrawn by its client once its
  // row is read (the rows compare as created), leaving the attorney free.
  withdrawBooked(booking.requests.before.instant);
  booking.requests.after = {
    S: bookingRequest("S", "scheduled", soonSlot(60)),
    H: bookingRequest("H", "scheduled", soonSlot(90)),
    instant: bookingRequest("H", "instant"),
  };
  withdrawBooked(booking.requests.after.instant);
}

function withdrawBooked(request) {
  assert.equal(
    as(
      "authenticated",
      request.account.auth,
      `select outcome from public.request_withdraw('${request.id}');`,
      { db: BOOKING_DB, commit: true },
    ),
    "withdrawn",
  );
}

const at = (timestamp) => Date.parse(timestamp);

async function deadlineChecks() {
  await check(
    "MIG-3 the scheduled response deadline migration follows migration 124, its bytes are the pinned bytes, it is registered (sequence 125, depending on 124, the Program work item and decision, a valid lifecycle) and it applies without notices",
    () => {
      assert.equal(booking.sha256, DEADLINE_SHA256);
      assert.equal(booking.registration.sequence, DEADLINE_SEQUENCE);
      assert.deepEqual(booking.notices, []);
      return booking.registration;
    },
  );
  await check(
    "DEF-2 before the migration (the defect): a scheduled Request's response deadline is its creation plus the three-hour window although its Hold, and so the Request, ends earlier (at the slot start less five minutes, or ten minutes after creation)",
    () => {
      const { S, H } = booking.requests.before;
      for (const r of [S, H]) {
        assert.equal(r.state, "slot_held");
        // The stored deadline is set within the statement that creates the
        // Request (created_at is the transaction's start).
        const window = at(r.response_deadline_at) - at(r.created_at);
        assert.ok(
          window >= SCHEDULED_WINDOW_SECONDS * 1000 &&
            window < SCHEDULED_WINDOW_SECONDS * 1000 + 5000,
          String(window),
        );
        assert.ok(at(r.hold_expires_at) < at(r.response_deadline_at));
      }
      assert.equal(at(S.hold_expires_at), at(S.slot) - PRE_SLOT_SECONDS * 1000);
    },
  );
  await check(
    "DL-1 after it, a scheduled Request's response deadline is exactly its Hold's expiry: the slot start less the pre-slot interval when that binds, the Hold window when that binds; the instant (Talk Now) deadline is unchanged (creation plus the instant window), and the Request still expires with its Hold",
    () => {
      const { S, H, instant } = booking.requests.after;
      for (const r of [S, H]) {
        assert.equal(r.state, "slot_held");
        assert.equal(r.response_deadline_at, r.hold_expires_at);
      }
      assert.equal(
        at(S.response_deadline_at),
        at(S.slot) - PRE_SLOT_SECONDS * 1000,
      );
      assert.ok(
        Math.abs(at(H.response_deadline_at) - at(H.created_at) - 600000) < 5000,
      );
      for (const r of [booking.requests.before.instant, instant]) {
        assert.equal(r.hold_expires_at, null);
        const window = at(r.response_deadline_at) - at(r.created_at);
        assert.ok(
          window >= INSTANT_WINDOW_SECONDS * 1000 &&
            window < INSTANT_WINDOW_SECONDS * 1000 + 5000,
          String(window),
        );
      }
      // The decide-by instant the attorney sees is the deadline itself.
      assert.equal(
        B(
          `select (public.decision_deadline('${S.id}') = r.response_deadline_at)::text from public.consultation_requests as r where r.id = '${S.id}';`,
        ),
        "true",
      );
      // An earlier Request keeps its stored deadline.
      assert.equal(
        B(
          `select (response_deadline_at = '${booking.requests.before.S.response_deadline_at}'::timestamptz)::text from public.consultation_requests where id = '${booking.requests.before.S.id}';`,
        ),
        "true",
      );
    },
  );
  await check(
    "DL-2 the integrity guard still fixes a deadline once set: moving a scheduled deadline later, earlier to anything but its Hold's expiry, or in any other transition is refused (55000)",
    () => {
      const refusedHere = (statement) => {
        const result = psql(`begin; ${statement} rollback;`, BOOKING_DB);
        assert.notEqual(result.status, 0, statement);
        return sqlstateOf(result.stderr);
      };
      const { S } = booking.requests.after;
      for (const change of [
        "response_deadline_at = response_deadline_at + interval '1 second'",
        "response_deadline_at = response_deadline_at - interval '1 second'",
        "state = 'awaiting_attorney', response_deadline_at = response_deadline_at - interval '1 second'",
      ]) {
        assert.equal(
          refusedHere(
            `update public.consultation_requests set ${change} where id = '${S.id}';`,
          ),
          "55000",
          change,
        );
      }
    },
  );
}

// H1: a jurisdiction-scoped holder of one capability.
function scopedStaffMember(capability, jurisdiction) {
  const account = newAccount();
  sql(
    `insert into public.staff_profiles (user_id, staff_state) values ('${account.user}', 'active');
     insert into public.capability_grants (id, user_id, capability_code, granted_by_user_id, jurisdiction_id, granted_at, expires_at, revoked_at)
     values ('${uid()}', '${account.user}', ${lit(capability)}, '${account.user}', '${jurisdiction}', now() - interval '1 day', null, null);`,
  );
  return account;
}

const idArray = (ids) =>
  `array[${ids.map((id) => `'${id}'::uuid`).join(", ")}]::uuid[]`;

// The rows as one JSON text (empty: []).
const rowsAs = (account, statement, aal = "aal2") =>
  JSON.parse(
    as(
      "authenticated",
      account.auth,
      `select coalesce(json_agg(x)::jsonb::text, '[]') from (${statement}) as x;`,
      { aal },
    ),
  );

async function batchedChecks() {
  await check(
    "MIG-2 the batched scope reads migration follows migration 123, its bytes are the pinned bytes, it is registered (sequence 124, depending on 123, the Program work item and decision, a valid lifecycle) and it applies without notices",
    () => {
      const batched = report.migrations.batched;
      assert.ok(batched, `${BATCHED} was applied`);
      assert.equal(batched.sha256, BATCHED_SHA256);
      assert.equal(batched.registration.sequence, BATCHED_SEQUENCE);
      assert.deepEqual(batched.notices, []);
      return batched.registration;
    },
  );
  const all = [world.AZ, world.NM, world.UT];
  const perJurisdiction = (account, ids, aal = "aal2") =>
    ids.flatMap((id) =>
      rowsAs(
        account,
        `select '${id}'::uuid as jurisdiction_id, m.* from public.staff_jurisdiction_regulatory_modes('${id}') as m`,
        aal,
      ),
    );
  const batchedModes = (account, ids, aal = "aal2") =>
    rowsAs(
      account,
      `select * from public.staff_jurisdictions_regulatory_modes(${idArray(ids)})`,
      aal,
    );
  // Code-unit order, as the database's C collation orders them.
  const keyOf = (r) => [r.jurisdiction_id, r.code, r.regulatory_mode_id];
  const sortRows = (rows) =>
    [...rows].sort((a, b) => {
      const [x, y] = [keyOf(a), keyOf(b)];
      const at = x.findIndex((value, i) => value !== y[i]);
      return at < 0 ? 0 : x[at] < y[at] ? -1 : 1;
    });
  await check(
    "BATCH-1 staff_jurisdictions_regulatory_modes answers, for many jurisdictions in one call, exactly the rows staff_jurisdiction_regulatory_modes answers for each (with the jurisdiction id): every listed jurisdiction for a global holder, only its own jurisdiction for a jurisdiction-scoped holder, nothing for a holder of another capability, at aal1, for a non-staff account, or for a null, empty, oversized or null-holding array",
    () => {
      const global = batchedModes(world.staff, all);
      assert.deepEqual(global, sortRows(perJurisdiction(world.staff, all)));
      // Arizona one mode, New Mexico none, Utah two.
      assert.equal(global.length, 3);
      const scoped = scopedStaffMember("manage_policy_configuration", world.AZ);
      const own = batchedModes(scoped, all);
      assert.deepEqual(own, sortRows(perJurisdiction(scoped, all)));
      assert.deepEqual(
        own.map((r) => r.jurisdiction_id),
        [world.AZ],
      );
      assert.deepEqual(batchedModes(world.config, all), []);
      assert.deepEqual(perJurisdiction(world.config, all), []);
      assert.deepEqual(batchedModes(world.staff, all, "aal1"), []);
      assert.deepEqual(batchedModes(newAccount(), all), []);
      for (const argument of [
        "null::uuid[]",
        "array[]::uuid[]",
        `array[${lit(world.AZ)}::uuid, null]::uuid[]`,
        "(select array_agg(gen_random_uuid()) from generate_series(1, 1001))",
      ]) {
        assert.equal(
          as(
            "authenticated",
            world.staff.auth,
            `select count(*) from public.staff_jurisdictions_regulatory_modes(${argument});`,
            { aal: "aal2" },
          ),
          "0",
          argument,
        );
      }
      // A duplicate answers once.
      assert.deepEqual(batchedModes(world.staff, [world.AZ, world.AZ]), [
        ...global.filter((r) => r.jurisdiction_id === world.AZ),
      ]);
    },
  );
  const held = (account, capability, ids, aal = "aal2") =>
    rowsAs(
      account,
      `select jurisdiction_id from public.staff_capability_jurisdictions(${lit(capability)}, ${idArray(ids)})`,
      aal,
    ).map((r) => r.jurisdiction_id);
  const one = (account, statement) =>
    as("authenticated", account.auth, `select ${statement};`, {
      aal: "aal2",
    });
  await check(
    "BATCH-2 staff_capability_jurisdictions answers, of many jurisdictions in one call, exactly those has_staff_capability (and, for manage_attorney_verification, has_manage_attorney_verification_scope) answers true for one at a time: all for a global grant, its own for a jurisdiction-scoped grant, none for another capability, at aal1, for a non-staff account or a bad array",
    () => {
      const sorted = [...all].sort();
      const scoped = scopedStaffMember("manage_policy_configuration", world.NM);
      const verifier = scopedStaffMember(
        "manage_attorney_verification",
        world.UT,
      );
      for (const [account, capability, expected] of [
        [world.staff, "manage_policy_configuration", sorted],
        [world.staff, "manage_jurisdiction_configuration", sorted],
        [world.config, "manage_policy_configuration", []],
        [scoped, "manage_policy_configuration", [world.NM]],
        [scoped, "manage_jurisdiction_configuration", []],
        [verifier, "manage_attorney_verification", [world.UT]],
        [world.staff, "manage_attorney_verification", []],
      ]) {
        assert.deepEqual(held(account, capability, all), expected, capability);
        assert.deepEqual(
          all
            .filter(
              (id) =>
                one(
                  account,
                  `public.has_staff_capability(${lit(capability)}, '${id}', false)`,
                ) === "t",
            )
            .sort(),
          expected,
          capability,
        );
      }
      assert.deepEqual(
        all
          .filter(
            (id) =>
              one(
                verifier,
                `public.has_manage_attorney_verification_scope('${id}', false)`,
              ) === "t",
          )
          .sort(),
        [world.UT],
      );
      assert.deepEqual(
        held(world.staff, "manage_policy_configuration", all, "aal1"),
        [],
      );
      assert.deepEqual(
        held(newAccount(), "manage_policy_configuration", all),
        [],
      );
      for (const argument of [
        "null::uuid[]",
        "array[]::uuid[]",
        `array[${lit(world.AZ)}::uuid, null]::uuid[]`,
        "(select array_agg(gen_random_uuid()) from generate_series(1, 1001))",
      ]) {
        assert.equal(
          one(
            world.staff,
            `count(*) from public.staff_capability_jurisdictions('manage_policy_configuration', ${argument})`,
          ),
          "0",
          argument,
        );
      }
      assert.equal(
        one(
          world.staff,
          `count(*) from public.staff_capability_jurisdictions(null, ${idArray(all)})`,
        ),
        "0",
      );
    },
  );
  await check(
    "SEC-2 both batched reads are security definer, stable, with the pinned search_path, owned by postgres and executable by authenticated only (anon, service_role and public hold nothing), exactly as staff_jurisdiction_regulatory_modes",
    () => {
      const attrs = (fn) =>
        sql(
          `select prosecdef::text || ':' || provolatile::text || ':' || array_to_string(proconfig, ';') || ':' || proowner::regrole::text || ':' || coalesce(array_to_string(proacl, ';'), '') from pg_proc where oid = 'public.${fn}'::regprocedure;`,
        );
      const expected =
        "true:s:search_path=pg_catalog, pg_temp:postgres:postgres=X/postgres;authenticated=X/postgres";
      assert.equal(
        attrs("staff_jurisdiction_regulatory_modes(uuid)"),
        expected,
      );
      assert.equal(
        attrs("staff_jurisdictions_regulatory_modes(uuid[])"),
        expected,
      );
      assert.equal(
        attrs("staff_capability_jurisdictions(text, uuid[])"),
        expected,
      );
      for (const role of ["anon", "service_role"]) {
        for (const fn of [
          "staff_jurisdictions_regulatory_modes(uuid[])",
          "staff_capability_jurisdictions(text, uuid[])",
        ]) {
          assert.equal(
            sql(
              `select has_function_privilege('${role}', 'public.${fn}', 'execute');`,
            ),
            "f",
            `${role} ${fn}`,
          );
        }
      }
      assert.equal(
        as(
          "anon",
          null,
          `select count(*) from public.staff_capability_jurisdictions('manage_policy_configuration', ${idArray(all)});`,
        ),
        "ERROR 42501",
      );
    },
  );
}

// --- M3: the claim of one matter's jobs of one type --------------------------

// One email Notification about a Request (to its own synthetic recipient),
// planted by the owner (triggers bypassed) as the S10 outbox writes it, with
// one job of the given type.
function plantMatterJob(request, jobType) {
  const notification = uid();
  const recipient = bookingAccount().user;
  B(
    `set session_replication_role = replica;
     insert into public.notifications (id, recipient_user_id, notification_type, source_event_type, source_event_id, channel, state)
       values ('${notification}', '${recipient}', 'request_awaiting_decision', 'consultation_request.awaiting_attorney', '${request}', 'email', 'pending');
     set session_replication_role = origin;`,
  );
  return B(
    `select public.job_enqueue(${lit(jobType)}, 'notification', '${notification}', clock_timestamp(), 8);`,
  );
}

const WORKER = "synthetic-m3-worker";

// The claim as the worker credential (committed): the claimed job ids.
function typedClaim(request, jobType, limit = 10) {
  const line = as(
    "service_role",
    null,
    `select coalesce(json_agg(x.job_id order by x.job_id), '[]'::json)::text from public.job_claim_for_matter_of_type(${lit(WORKER)}, 60, ${limit}, 'consultation_request', ${lit(request)}, ${lit(jobType)}) as x;`,
    { db: BOOKING_DB, commit: true },
  );
  return JSON.parse(line);
}

function matterClaim(request) {
  const line = as(
    "service_role",
    null,
    `select coalesce(json_agg(x.job_id order by x.job_id), '[]'::json)::text from public.job_claim_for_matter(${lit(WORKER)}, 60, 50, 'consultation_request', ${lit(request)}) as x;`,
    { db: BOOKING_DB, commit: true },
  );
  return JSON.parse(line);
}

const jobState = (id) =>
  B(
    `select state || '|' || attempt_count || '|' || coalesce(locked_by, '') from public.operational_jobs where id = '${id}';`,
  );

async function typedClaimChecks() {
  await check(
    "MIG-4 the matter job claim of one type follows migration 125, its bytes are the pinned bytes, it is registered (sequence 126, depending on 125, the Program work item and decision, a valid lifecycle) and it applies without notices",
    () => {
      assert.ok(booking.typed, `${TYPED} was applied`);
      assert.equal(booking.typed.sha256, TYPED_SHA256);
      assert.equal(booking.typed.registration.sequence, TYPED_SEQUENCE);
      assert.deepEqual(booking.typed.notices, []);
      return booking.typed.registration;
    },
  );
  await check(
    "CAT-4 job_claim_for_matter_of_type is volatile, security definer, owned by postgres, with the pinned search_path and 3 second lock timeout, executable by service_role only, and its body is job_claim_for_matter's with exactly two additions: the job type bound and the job type condition",
    () => {
      const row = JSON.parse(
        B(
          `select json_build_object(
             'volatile', p.provolatile, 'definer', p.prosecdef, 'owner', pg_get_userbyid(p.proowner),
             'config', p.proconfig, 'src', p.prosrc,
             'matter', (select m.prosrc from pg_proc m where m.oid = 'public.job_claim_for_matter(text,integer,integer,text,uuid)'::regprocedure),
             'service_role', has_function_privilege('service_role', p.oid, 'execute'),
             'authenticated', has_function_privilege('authenticated', p.oid, 'execute'),
             'anon', has_function_privilege('anon', p.oid, 'execute'),
             'public', exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a where a.grantee = 0 and a.privilege_type = 'EXECUTE'))::text
           from pg_proc p where p.oid = 'public.job_claim_for_matter_of_type(text,integer,integer,text,uuid,text)'::regprocedure;`,
        ),
      );
      assert.equal(row.volatile, "v");
      assert.equal(row.definer, true);
      assert.equal(row.owner, "postgres");
      assert.deepEqual(row.config, [
        "search_path=pg_catalog, pg_temp",
        "lock_timeout=3s",
      ]);
      assert.equal(row.service_role, true);
      assert.equal(row.authenticated, false);
      assert.equal(row.anon, false);
      assert.equal(row.public, false);
      const additions = [
        "\n     or p_job_type is null\n     or p_job_type collate \"C\" !~ '^[a-z][a-z0-9_.]{2,63}$'",
        "\n      and j.job_type = p_job_type",
      ];
      let body = row.src;
      for (const addition of additions) {
        assert.equal(body.split(addition).length, 2, addition);
        body = body.replace(addition, "");
      }
      assert.equal(body, row.matter);
    },
  );
  await check(
    "CLAIM-1 the payment step's claim takes only its Request's job of the named type: the Request's earlier notification jobs and another Request's job of the same type stay pending and untouched; the matter claim then takes the notifications and never the job already leased",
    () => {
      const request = booking.requests.after.S.id;
      const other = booking.requests.after.H.id;
      const notes = [
        plantMatterJob(request, "notification.deliver"),
        plantMatterJob(request, "notification.deliver"),
      ];
      const checkout = plantMatterJob(request, "synthetic.checkout");
      const elsewhere = plantMatterJob(other, "synthetic.checkout");
      assert.deepEqual(typedClaim(request, "synthetic.checkout"), [checkout]);
      assert.equal(jobState(checkout), `running|1|${WORKER}`);
      for (const id of [...notes, elsewhere]) {
        assert.equal(jobState(id), "pending|0|", id);
      }
      // Nothing more of that type is due for the Request.
      assert.deepEqual(typedClaim(request, "synthetic.checkout"), []);
      assert.deepEqual(typedClaim(request, "synthetic.unknown"), []);
      const rest = matterClaim(request);
      for (const id of notes) {
        assert.ok(rest.includes(id), id);
      }
      assert.ok(!rest.includes(checkout));
      assert.ok(!rest.includes(elsewhere));
      assert.equal(jobState(elsewhere), "pending|0|");
      return { checkout, notes: notes.length, matterClaimed: rest.length };
    },
  );
  await check(
    "CLAIM-2 a job type that is null or outside the operational job format raises 22023 like every other invalid argument, and an unknown Request answers no row",
    () => {
      const request = booking.requests.after.S.id;
      for (const jobType of [
        null,
        "",
        "Payment.checkout",
        "pc",
        "payment checkout",
        `p${"a".repeat(64)}`,
      ]) {
        assert.equal(
          as(
            "service_role",
            null,
            `select count(*) from public.job_claim_for_matter_of_type(${lit(WORKER)}, 60, 5, 'consultation_request', ${lit(request)}, ${lit(jobType)});`,
            { db: BOOKING_DB },
          ),
          "ERROR 22023",
          String(jobType),
        );
      }
      assert.equal(
        as(
          "service_role",
          null,
          `select count(*) from public.job_claim_for_matter_of_type('bad worker', 60, 5, 'consultation_request', ${lit(request)}, 'synthetic.checkout');`,
          { db: BOOKING_DB },
        ),
        "ERROR 22023",
      );
      assert.equal(
        as(
          "service_role",
          null,
          `select count(*) from public.job_claim_for_matter_of_type(${lit(WORKER)}, 60, 5, 'consultation_request', ${lit(uid())}, 'synthetic.checkout');`,
          { db: BOOKING_DB },
        ),
        "0",
      );
    },
  );
  await check(
    "SEC-3 a signed-in user and an anonymous caller cannot claim jobs with it (42501)",
    () => {
      const request = booking.requests.after.S.id;
      const statement = `select count(*) from public.job_claim_for_matter_of_type(${lit(WORKER)}, 60, 5, 'consultation_request', ${lit(request)}, 'synthetic.checkout');`;
      assert.equal(
        as("authenticated", uid(), statement, { db: BOOKING_DB }),
        "ERROR 42501",
      );
      assert.equal(
        as("anon", null, statement, { db: BOOKING_DB }),
        "ERROR 42501",
      );
    },
  );
}

// --- Talk Now as one attorney-level state ------------------------------------

// The attorney's request in one of their sessions (aal2, that provider
// session's session_id and exp claims).
function asAttorney(session, statement, commit = false) {
  return as("authenticated", booking.attorneyAccount.auth, statement, {
    db: BOOKING_DB,
    aal: "aal2",
    claims: {
      session_id: session,
      exp: Math.floor(Date.now() / 1000) + 3600,
    },
    commit,
  });
}

function talkStatus(session) {
  return JSON.parse(
    asAttorney(
      session,
      "select coalesce((select row_to_json(x)::text from public.attorney_instant_status() as x), 'null');",
    ),
  );
}

const presence = () =>
  B(
    `select observed::text || '|' || reason from public.scheduling_presence('${booking.attorney}');`,
  );

// The owner moves an intent's lease (triggers bypassed: the integrity trigger
// lets an expiry only move forward) to simulate time passing.
function leaseIn(session, seconds) {
  B(
    `set session_replication_role = replica;
     update public.instant_availability_intents set expires_at = clock_timestamp() + make_interval(secs => ${seconds}) where application_session_id = '${session}';
     set session_replication_role = origin;`,
  );
}

const leaseOf = (session) =>
  Number(
    B(
      `select extract(epoch from expires_at - clock_timestamp())::integer from public.instant_availability_intents where application_session_id = '${session}';`,
    ),
  );

async function talkChecks() {
  await check(
    "MIG-5 the attorney-level Talk Now migration follows migration 126, its bytes are the pinned bytes, it is registered (sequence 127, depending on 126, the Program work item and decision, a valid lifecycle) and it applies without notices",
    () => {
      assert.ok(booking.talk, `${TALK} was applied`);
      assert.equal(booking.talk.sha256, TALK_SHA256);
      assert.equal(booking.talk.registration.sequence, TALK_SEQUENCE);
      assert.deepEqual(booking.talk.notices, []);
      return booking.talk.registration;
    },
  );
  await check(
    "DEF-3 before the migration (the defect): with Talk Now turned on in session A, the directory's presence is observed but session B's status reads off (only A counted as another session)",
    () => {
      assert.equal(booking.presenceBefore, "true|presence_observed");
      assert.equal(booking.talkBefore.instant_on, false);
      assert.equal(booking.talkBefore.other_sessions_on, 1);
      assert.equal(booking.talkBefore.session_active, true);
    },
  );
  await check(
    "TN-1 after it, every signed-in session reads the one state the directory reads: session B and session A both read on, with the latest live expiry, while presence is observed",
    () => {
      leaseIn(booking.sessionA, 3600);
      assert.equal(presence(), "true|presence_observed");
      const fromB = talkStatus(booking.sessionB);
      assert.equal(fromB.instant_on, true);
      assert.ok(fromB.intent_expires_at);
      assert.equal(fromB.other_sessions_on, 1);
      const fromA = talkStatus(booking.sessionA);
      assert.equal(fromA.instant_on, true);
      assert.equal(fromA.other_sessions_on, 0);
      assert.equal(fromA.intent_expires_at, fromB.intent_expires_at);
    },
  );
  await check(
    "TN-2 a heartbeat from session B keeps the attorney's Talk Now alive: A's lease, about to lapse, moves forward to the presence window (600 s), never past A's own session expiry",
    () => {
      leaseIn(booking.sessionA, 30);
      assert.ok(leaseOf(booking.sessionA) <= 30);
      assert.equal(
        asAttorney(
          booking.sessionB,
          "select public.scheduling_touch_session();",
          true,
        ),
        "observed",
      );
      const lease = leaseOf(booking.sessionA);
      assert.ok(lease > 550 && lease <= 600, String(lease));
      assert.equal(talkStatus(booking.sessionB).instant_on, true);
    },
  );
  await check(
    "TN-3 expiry: when no session was heard from within the window the lease lapses, a later heartbeat never revives it, and every session and the directory read off",
    () => {
      leaseIn(booking.sessionA, -1);
      assert.equal(
        asAttorney(
          booking.sessionB,
          "select public.scheduling_touch_session();",
          true,
        ),
        "observed",
      );
      assert.ok(leaseOf(booking.sessionA) < 0, "the lapsed lease stays lapsed");
      assert.equal(presence(), "false|presence_not_observed");
      assert.equal(talkStatus(booking.sessionB).instant_on, false);
      assert.equal(talkStatus(booking.sessionA).instant_on, false);
    },
  );
  await check(
    "TN-4 any session turns it off: turned on in session A, turned off from session B, every intent is revoked, and both sessions and the directory read off",
    () => {
      assert.equal(
        asAttorney(
          booking.sessionA,
          "select public.attorney_set_instant_intent(true);",
          true,
        ),
        "enabled",
      );
      assert.equal(talkStatus(booking.sessionB).instant_on, true);
      assert.equal(presence(), "true|presence_observed");
      assert.equal(
        asAttorney(
          booking.sessionB,
          "select public.attorney_set_instant_intent(false);",
          true,
        ),
        "disabled",
      );
      assert.equal(
        B(
          `select count(*) from public.instant_availability_intents where attorney_id = '${booking.attorney}' and revoked_at is null;`,
        ),
        "0",
      );
      assert.equal(talkStatus(booking.sessionA).instant_on, false);
      assert.equal(talkStatus(booking.sessionB).instant_on, false);
      assert.equal(presence(), "false|presence_not_observed");
    },
  );
  await check(
    "TN-5 an ended session's intent is never renewed by another session's heartbeat, and the two functions keep their grants: the renewal executable by no API role, the status by authenticated only (security definer)",
    () => {
      assert.equal(
        asAttorney(
          booking.sessionA,
          "select public.attorney_set_instant_intent(true);",
          true,
        ),
        "enabled",
      );
      leaseIn(booking.sessionA, 30);
      B(
        `update public.application_sessions set ended_at = clock_timestamp() where id = '${booking.sessionA}';`,
      );
      asAttorney(
        booking.sessionB,
        "select public.scheduling_touch_session();",
        true,
      );
      assert.ok(leaseOf(booking.sessionA) <= 30);
      assert.equal(talkStatus(booking.sessionB).instant_on, false);
      const grants = JSON.parse(
        B(
          `select json_build_object(
             'renew', (select json_build_array(has_function_privilege('anon', p.oid, 'execute'), has_function_privilege('authenticated', p.oid, 'execute'), has_function_privilege('service_role', p.oid, 'execute'), p.prosecdef) from pg_proc p where p.oid = 'public.scheduling_renew_instant_lease(uuid,timestamptz)'::regprocedure),
             'status', (select json_build_array(has_function_privilege('anon', p.oid, 'execute'), has_function_privilege('authenticated', p.oid, 'execute'), has_function_privilege('service_role', p.oid, 'execute'), p.prosecdef) from pg_proc p where p.oid = 'public.attorney_instant_status()'::regprocedure))::text;`,
        ),
      );
      assert.deepEqual(grants.renew, [false, false, false, false]);
      assert.deepEqual(grants.status, [false, true, false, true]);
    },
  );
}

// --- Staff directory search --------------------------------------------------

// A client account with a display name (synthetic), created in order so the
// earliest are on the last page of the newest-first list.
function searchClient(name, offsetSeconds) {
  const account = newAccount();
  sql(
    `update public.users set display_name = ${lit(name)}, created_at = now() - make_interval(secs => ${offsetSeconds}) where id = '${account.user}';
     insert into public.client_profiles (id, user_id) values ('${uid()}', '${account.user}');`,
  );
  return account.user;
}

// An attorney profile under review with a display name, licensed in one
// jurisdiction.
function searchAttorney(name, jurisdiction, offsetSeconds) {
  const account = newAccount();
  const profile = uid();
  sql(
    `insert into public.attorney_profiles (id, user_id, profile_state, display_name, years_experience) values ('${profile}', '${account.user}', 'under_review', ${lit(name)}, 3);
     update public.attorney_profiles set updated_at = now() - make_interval(secs => ${offsetSeconds}) where id = '${profile}';
     insert into public.licenses (id, attorney_id, jurisdiction_id, license_number, reported_status) values ('${uid()}', '${profile}', '${jurisdiction}', 'SYN-SRCH-${profile.slice(0, 8)}', 'synthetic-active');`,
  );
  return profile;
}

const searchIds = (who, statement, options = {}) => {
  const line = as("authenticated", who.auth, statement, {
    aal: "aal2",
    ...options,
  });
  return line.startsWith("ERROR") ? line : JSON.parse(line);
};

const clientSearch = (who, state, text, offset = 0, options = {}) =>
  searchIds(
    who,
    `select coalesce(json_agg(x.user_id order by x.created_at desc, x.user_id), '[]'::json)::text from public.staff_clients_search(${lit(state)}, ${lit(text)}, ${offset}) as x;`,
    options,
  );

const stageSearch = (who, section, text, offset = 0, options = {}) =>
  searchIds(
    who,
    `select coalesce(json_agg(x.attorney_id order by x.recorded_at desc, x.attorney_id), '[]'::json)::text from public.staff_profile_stage_search(${lit(section)}, ${lit(text)}, ${offset}) as x;`,
    options,
  );

function seedSearch() {
  const clients = [];
  for (let n = 1; n <= 30; n += 1) {
    clients.push(
      searchClient(`Zqclient ${String(n).padStart(2, "0")}`, 3000 - n),
    );
  }
  world.search = {
    clients,
    percent: searchClient("Zq 100% Client", 10),
    underscore: searchClient("Zq_score Client", 11),
    backslash: searchClient("Zq back\\slash Client", 12),
    suspended: searchClient("Zqclient suspended", 13),
    lawyers: [],
  };
  sql(
    `update public.users set account_state = 'suspended' where id = '${world.search.suspended}';`,
  );
  for (let n = 1; n <= 30; n += 1) {
    world.search.lawyers.push(
      searchAttorney(
        `Zqlawyer ${String(n).padStart(2, "0")}`,
        n % 2 === 0 ? world.AZ : world.NM,
        3000 - n,
      ),
    );
  }
  world.search.lawyerPercent = searchAttorney("Zq 50% Lawyer", world.AZ, 5);
  world.search.clientStaff = staffMember(["manage_client_accounts"]);
  world.search.verifier = staffMember(["manage_attorney_verification"]);
  world.search.scoped = newAccount();
  sql(
    `insert into public.staff_profiles (user_id, staff_state) values ('${world.search.scoped.user}', 'active');
     insert into public.capability_grants (id, user_id, capability_code, granted_by_user_id, jurisdiction_id, granted_at, expires_at, revoked_at)
       values ('${uid()}', '${world.search.scoped.user}', 'manage_attorney_verification', '${world.search.scoped.user}', '${world.AZ}', now() - interval '1 day', null, null);`,
  );
  world.search.plain = staffMember([]);
}

async function searchChecks() {
  await check(
    "MIG-6 the staff directory search migration follows migration 127, its bytes are the pinned bytes, it is registered (sequence 128, depending on 127, the Program work item and decision, a valid lifecycle) and it applies without notices",
    () => {
      const own = report.migrations.search;
      assert.ok(own, `${SEARCH} was applied`);
      assert.equal(own.sha256, SEARCH_SHA256);
      assert.equal(own.registration.sequence, SEARCH_SEQUENCE);
      assert.deepEqual(own.notices, []);
      return own.registration;
    },
  );
  seedSearch();
  const s = world.search;
  await check(
    "SRCH-1 the client search covers the whole list: a client beyond the first page of staff_clients is found by name, and a search matching 31 accounts pages 25 plus one, then the rest, newest first",
    () => {
      const firstPage = searchIds(
        s.clientStaff,
        "select coalesce(json_agg(x.user_id), '[]'::json)::text from public.staff_clients(null, 0) as x;",
      );
      assert.ok(
        !firstPage.includes(s.clients[2]),
        "client 03 is not on page 1",
      );
      assert.deepEqual(clientSearch(s.clientStaff, null, "zqclient 03"), [
        s.clients[2],
      ]);
      const page1 = clientSearch(s.clientStaff, null, " Zqclient ");
      assert.equal(page1.length, 26);
      const page2 = clientSearch(s.clientStaff, null, "Zqclient", 25);
      assert.equal(page2.length, 6);
      assert.ok(!page1.slice(0, 25).some((id) => page2.includes(id)));
      assert.deepEqual(clientSearch(s.clientStaff, "suspended", "zqclient"), [
        s.suspended,
      ]);
    },
  );
  await check(
    "SRCH-2 the search text is matched literally: %, _ and \\ match only themselves, never as LIKE wildcards",
    () => {
      assert.deepEqual(clientSearch(s.clientStaff, null, "100%"), [s.percent]);
      assert.deepEqual(clientSearch(s.clientStaff, null, "%"), [s.percent]);
      assert.deepEqual(clientSearch(s.clientStaff, null, "zq_"), [
        s.underscore,
      ]);
      assert.deepEqual(clientSearch(s.clientStaff, null, "_"), [s.underscore]);
      assert.deepEqual(clientSearch(s.clientStaff, null, "\\"), [s.backslash]);
      assert.deepEqual(stageSearch(s.verifier, "under_review", "50%"), [
        s.lawyerPercent,
      ]);
      assert.deepEqual(stageSearch(s.verifier, "under_review", "%"), [
        s.lawyerPercent,
      ]);
    },
  );
  await check(
    "SRCH-3 the bounds answer nothing: an empty, blank, null or 81-character text, an unknown account state or section, and an offset past 100000",
    () => {
      for (const text of ["", "   ", null, "z".repeat(81)]) {
        assert.deepEqual(
          clientSearch(s.clientStaff, null, text),
          [],
          String(text),
        );
        assert.deepEqual(stageSearch(s.verifier, "under_review", text), []);
      }
      assert.deepEqual(clientSearch(s.clientStaff, "unknown", "zq"), []);
      assert.deepEqual(clientSearch(s.clientStaff, null, "zq", 100025), []);
      assert.deepEqual(stageSearch(s.verifier, "waitlist", "zq"), []);
      assert.deepEqual(
        stageSearch(s.verifier, "under_review", "zq", 100025),
        [],
      );
    },
  );
  await check(
    "SRCH-4 the attorney search covers a stage's whole list within the caller's scope: a global verifier finds a profile beyond the first page; a verifier scoped to Arizona finds only Arizona-licensed profiles",
    () => {
      assert.deepEqual(stageSearch(s.verifier, "under_review", "zqlawyer 03"), [
        s.lawyers[2],
      ]);
      assert.equal(
        stageSearch(s.verifier, "under_review", "zqlawyer").length,
        26,
      );
      assert.equal(
        stageSearch(s.verifier, "under_review", "zqlawyer", 25).length,
        5,
      );
      assert.deepEqual(stageSearch(s.verifier, "approved", "zqlawyer"), []);
      const scoped = [
        ...stageSearch(s.scoped, "under_review", "zqlawyer"),
        ...stageSearch(s.scoped, "under_review", "zqlawyer", 25),
      ];
      assert.deepEqual(
        [...scoped].sort(),
        s.lawyers.filter((_, i) => (i + 1) % 2 === 0).sort(),
      );
      assert.deepEqual(
        stageSearch(s.scoped, "under_review", "zqlawyer 03"),
        [],
      );
    },
  );
  await check(
    "SRC-REF the refusals: an aal1 session, a staff member without the capability, a verifier asking for clients and a client-accounts holder asking for attorneys answer nothing; anon cannot execute either function, and no API role can execute staff_like_pattern (42501)",
    () => {
      assert.deepEqual(
        clientSearch(s.clientStaff, null, "zqclient 03", 0, { aal: "aal1" }),
        [],
      );
      assert.deepEqual(
        stageSearch(s.verifier, "under_review", "zqlawyer 03", 0, {
          aal: "aal1",
        }),
        [],
      );
      assert.deepEqual(clientSearch(s.plain, null, "zqclient"), []);
      assert.deepEqual(stageSearch(s.plain, "under_review", "zqlawyer"), []);
      assert.deepEqual(clientSearch(s.verifier, null, "zqclient"), []);
      assert.deepEqual(
        stageSearch(s.clientStaff, "under_review", "zqlawyer"),
        [],
      );
      assert.equal(
        as(
          "anon",
          null,
          "select count(*) from public.staff_clients_search(null, 'zq', 0);",
        ),
        "ERROR 42501",
      );
      assert.equal(
        as(
          "anon",
          null,
          "select count(*) from public.staff_profile_stage_search('under_review', 'zq', 0);",
        ),
        "ERROR 42501",
      );
      assert.equal(
        as(
          "authenticated",
          s.clientStaff.auth,
          "select public.staff_like_pattern('zq');",
          { aal: "aal2" },
        ),
        "ERROR 42501",
      );
      const grants = JSON.parse(
        sql(
          `select json_agg(json_build_array(p.proname, p.prosecdef, p.provolatile, has_function_privilege('authenticated', p.oid, 'execute'), has_function_privilege('service_role', p.oid, 'execute'), p.proconfig) order by p.proname)::text
           from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname in ('staff_clients_search', 'staff_profile_stage_search', 'staff_like_pattern');`,
        ),
      );
      assert.deepEqual(grants, [
        [
          "staff_clients_search",
          true,
          "s",
          true,
          false,
          ["search_path=pg_catalog, pg_temp"],
        ],
        [
          "staff_like_pattern",
          false,
          "i",
          false,
          false,
          ["search_path=pg_catalog, pg_temp"],
        ],
        [
          "staff_profile_stage_search",
          true,
          "s",
          true,
          false,
          ["search_path=pg_catalog, pg_temp"],
        ],
      ]);
    },
  );
}

async function refundChecks() {
  await check(
    "MIG-7 the released-authorization refund migration follows migration 128, its bytes are the pinned bytes, it is registered (sequence 129, depending on 128, the Program work item and decision, a valid lifecycle) and it applies without notices",
    () => {
      const own = booking.refund;
      assert.ok(own, `${REFUND} was applied`);
      assert.equal(own.sha256, REFUND_SHA256);
      assert.equal(own.registration.sequence, REFUND_SEQUENCE);
      assert.deepEqual(own.notices, []);
      return own.registration;
    },
  );
  await check(
    "DEF-4 before the migration (the defect): the provider's refund record for an authorization Rosuno released after the client withdrew is recorded as a contradiction with a critical unexpected_provider_refund exception",
    () => {
      const before = booking.refundBefore;
      assert.equal(
        before.refund.processing,
        "contradiction",
        before.refund.line,
      );
      assert.equal(before.state, "authorization_released");
      assert.deepEqual(before.exceptions, [
        ["unexpected_provider_refund", "critical"],
      ]);
      return before;
    },
  );
  await check(
    "REF-1 a released authorization's provider refund (refund.created, refund.updated and charge.refund.updated, after or before the provider confirms the cancellation) is consistent: no_effect, the payment unchanged, no exception",
    () => {
      const confirmed = releasedBooking(180);
      const pending = releasedBooking(240, { confirmed: false });
      assert.equal(paymentState(pending), "release_pending");
      const answers = [
        providerRefund(confirmed, "refund.created"),
        providerRefund(confirmed, "refund.updated"),
        providerRefund(confirmed, "charge.refund.updated"),
        providerRefund(pending, "refund.created"),
      ].map((event) => [event.outcome, event.processing]);
      assert.deepEqual(answers, [
        ["recorded", "no_effect"],
        ["recorded", "no_effect"],
        ["recorded", "no_effect"],
        ["recorded", "no_effect"],
      ]);
      assert.equal(paymentState(confirmed), "authorization_released");
      assert.equal(paymentState(pending), "release_pending");
      assert.deepEqual(exceptionsOfPayment(confirmed), []);
      assert.deepEqual(exceptionsOfPayment(pending), []);
      return { answers };
    },
  );
  await check(
    "REF-2 an unrequested refund of a captured charge still opens the critical unexpected_provider_refund exception (contradiction, nothing refunded); a refund larger than the released authorization is still a contradiction",
    () => {
      const p = authorizedBooking(300);
      assert.equal(
        B(`select public.payment_request_capture('${p.payment}');`),
        "capture_requested",
      );
      const captured = bookingEvent("payment_intent.succeeded", {
        kind: "capture_confirmed",
        payment_reference: p.reference,
        amount_minor: p.total,
        currency_code: "XTS",
      });
      assert.equal(captured.processing, "applied", captured.line);
      assert.equal(paymentState(p), "captured");
      const refund = providerRefund(p, "refund.created", 200);
      assert.equal(refund.processing, "contradiction", refund.line);
      assert.equal(paymentState(p), "captured");
      assert.equal(
        B(
          `select amount_refunded_minor from public.payment_transactions where id = '${p.payment}';`,
        ),
        "0",
      );
      assert.deepEqual(exceptionsOfPayment(p), [
        ["unexpected_provider_refund", "critical"],
      ]);
      const released = releasedBooking(360);
      const larger = providerRefund(
        released,
        "refund.created",
        released.total + 1,
      );
      assert.equal(larger.processing, "contradiction", larger.line);
      assert.deepEqual(exceptionsOfPayment(released), [
        ["unexpected_provider_refund", "critical"],
      ]);
      return { captured: refund.processing, larger: larger.processing };
    },
  );
  await check(
    "REF-3 the release is taken as expected only when the provider reports the refunded charge never captured: a released authorization whose charge the provider reports captured out of band (amount received equal to the total) and then refunded, or whose refund carries no such report, opens the critical unexpected_provider_refund exception (contradiction, the payment unchanged, nothing refunded)",
    () => {
      const outOfBand = releasedBooking(120);
      const captured = providerRefund(
        outOfBand,
        "refund.created",
        outOfBand.total,
        outOfBand.total,
      );
      assert.equal(captured.processing, "contradiction", captured.line);
      assert.equal(paymentState(outOfBand), "authorization_released");
      assert.deepEqual(exceptionsOfPayment(outOfBand), [
        ["unexpected_provider_refund", "critical"],
      ]);
      const unreported = releasedBooking(180);
      const silent = providerRefund(
        unreported,
        "refund.updated",
        unreported.total,
        null,
      );
      assert.equal(silent.processing, "contradiction", silent.line);
      assert.equal(paymentState(unreported), "authorization_released");
      assert.deepEqual(exceptionsOfPayment(unreported), [
        ["unexpected_provider_refund", "critical"],
      ]);
      for (const p of [outOfBand, unreported]) {
        assert.equal(
          B(
            `select amount_refunded_minor from public.payment_transactions where id = '${p.payment}';`,
          ),
          "0",
        );
      }
      return { outOfBand: captured.processing, unreported: silent.processing };
    },
  );
}

// F18: a captured payment, a finance staff member and the refund request.
function capturedBooking(offsetMinutes) {
  const p = authorizedBooking(offsetMinutes);
  assert.equal(
    B(`select public.payment_request_capture('${p.payment}');`),
    "capture_requested",
  );
  const captured = bookingEvent("payment_intent.succeeded", {
    kind: "capture_confirmed",
    payment_reference: p.reference,
    amount_minor: p.total,
    currency_code: "XTS",
  });
  assert.equal(captured.processing, "applied", captured.line);
  return p;
}

function financeStaff() {
  booking.finance ??= (() => {
    const account = bookingAccount();
    B(
      `insert into public.staff_profiles (user_id, staff_state) values ('${account.user}', 'active');
       insert into public.capability_grants (id, user_id, capability_code, granted_by_user_id, jurisdiction_id, granted_at, expires_at, revoked_at)
         values ('${uid()}', '${account.user}', 'manage_financial_operations', '${account.user}', null, now() - interval '1 day', null, null);`,
    );
    return account;
  })();
  return booking.finance;
}

function staffRefund(p, amounts) {
  const [share, platform, clientFee, other] = amounts;
  const line = as(
    "authenticated",
    financeStaff().auth,
    `select outcome || '|' || coalesce(refund_request_id::text, '') from public.staff_request_refund('${p.payment}', ${share}, ${platform}, ${clientFee}, ${other}, 'Synthetic staff refund reason');`,
    { db: BOOKING_DB, commit: true, aal: "aal2" },
  );
  const [outcome, request] = line.split("|");
  assert.equal(outcome, "requested", `staff_request_refund: ${line}`);
  return request;
}

const refundNotices = (p) =>
  JSON.parse(
    B(
      `select coalesce(json_agg(json_build_array(n.channel, n.notification_type, n.source_event_type, n.source_event_id, n.recipient_user_id, public.notification_link_path(n), public.notification_recipient_role(n)) order by n.channel), '[]'::json)::text
       from public.notifications as n where n.notification_type = 'refund_confirmed'
         and n.source_event_id in (select a.id from public.audit_events as a where a.resource_id = '${p.payment}');`,
    ),
  );

async function notifyChecks() {
  await check(
    "MIG-8 the refund notification migration follows migration 129, its bytes are the pinned bytes, it is registered (sequence 130, depending on 129, the Program work item and decision, a valid lifecycle) and it applies without notices; notifications_type_v5_check replaces v4 and admits exactly the listed types, refund_confirmed among them",
    () => {
      const own = booking.notify;
      assert.ok(own, `${NOTIFY} was applied`);
      assert.equal(own.sha256, NOTIFY_SHA256);
      assert.equal(own.registration.sequence, NOTIFY_SEQUENCE);
      assert.deepEqual(own.notices, []);
      // The v5 check replaced v4 and admitted exactly the listed types; P4
      // step 6 (20261221060000, NT-P4-1) replaced it with v6, which keeps
      // every v5 pair and admits exactly the listed types.
      assert.match(
        fs.readFileSync(path.join(MIGRATIONS, NOTIFY), "utf8"),
        /drop constraint notifications_type_v4_check,\n\s+add constraint notifications_type_v5_check/,
      );
      const checks = B(
        "select string_agg(conname, ',' order by conname) from pg_constraint where conrelid = 'public.notifications'::regclass and conname like 'notifications_type_v%_check';",
      );
      assert.equal(checks, LATEST_NOTIFICATION_TYPE_CHECK);
      const admitted = B(
        `select string_agg(t, ',' order by t) from unnest(public.notification_types()) as t where position(quote_literal(t) in (select pg_get_constraintdef(oid) from pg_constraint where conname = '${LATEST_NOTIFICATION_TYPE_CHECK}')) > 0;`,
      );
      const listed = B(
        "select string_agg(t, ',' order by t) from unnest(public.notification_types()) as t;",
      );
      assert.equal(admitted, listed);
      assert.ok(listed.split(",").includes("refund_confirmed"));
      return own.registration;
    },
  );
  await check(
    "NOT-1 a confirmed refund notifies the payment's client once, in-app and by email (refund_confirmed, partial or full, linking the client's payment record); a requested refund notifies no one, and a replayed confirmation adds nothing",
    () => {
      const p = capturedBooking(420);
      const client = p.request.account.user;
      const partial = staffRefund(p, [100, 0, 0, 0]);
      assert.deepEqual(refundNotices(p), []);
      const confirmation = {
        kind: "refund_observed",
        payment_reference: p.reference,
        refund_reference: `re_syn${uid().replaceAll("-", "").slice(0, 20)}`,
        refund_request_id: partial,
        amount_minor: 100,
        currency_code: "XTS",
        provider_status: "succeeded",
      };
      const confirmed = bookingEvent("refund.updated", confirmation);
      assert.equal(confirmed.processing, "applied", confirmed.line);
      const link = `/client/payments/${p.payment}`;
      const expected = [
        [
          "email",
          "refund_confirmed",
          "payment_refund.partial",
          partial,
          client,
          link,
          "client",
        ],
        [
          "in_app",
          "refund_confirmed",
          "payment_refund.partial",
          partial,
          client,
          link,
          "client",
        ],
      ];
      assert.deepEqual(refundNotices(p), expected);
      const replay = bookingEvent("charge.refund.updated", confirmation);
      assert.equal(replay.processing, "no_effect", replay.line);
      assert.deepEqual(refundNotices(p), expected);
      const jobs = B(
        `select count(*) from public.operational_jobs as j join public.notifications as n on n.id = j.subject_id
         where j.job_type = 'notification.deliver' and n.notification_type = 'refund_confirmed' and n.source_event_id = '${partial}';`,
      );
      assert.equal(jobs, "1");
      // The rest: a full refund of what remains.
      const remaining = JSON.parse(
        B(
          `select json_build_array(attorney_share_minor, platform_fee_minor, client_fee_minor, other_required_fee_minor)::text from public.payment_refundable_components('${p.payment}');`,
        ),
      );
      const full = staffRefund(p, remaining);
      const rest = remaining.reduce((a, b) => a + b, 0);
      const fully = bookingEvent("refund.updated", {
        ...confirmation,
        refund_reference: `re_syn${uid().replaceAll("-", "").slice(0, 20)}`,
        refund_request_id: full,
        amount_minor: rest,
      });
      assert.equal(fully.processing, "applied", fully.line);
      assert.equal(paymentState(p), "fully_refunded");
      assert.deepEqual(
        refundNotices(p)
          .filter((n) => n[3] === full)
          .map((n) => [n[0], n[2]]),
        [
          ["email", "payment_refund.full"],
          ["in_app", "payment_refund.full"],
        ],
      );
      return { partial: expected.length, rest };
    },
  );
  await check(
    "NOT-2 notification_refund_email answers the running delivery job of a refund email (amount, currency, scope, payment path) and nothing else; it is executable by service_role only",
    () => {
      const row = JSON.parse(
        B(
          `select json_build_array(j.id, n.source_event_id)::text from public.operational_jobs as j join public.notifications as n on n.id = j.subject_id
           where j.job_type = 'notification.deliver' and n.notification_type = 'refund_confirmed' order by j.created_at limit 1;`,
        ),
      );
      const [job] = row;
      const idle = B(
        `select count(*) from public.notification_refund_email('${job}');`,
      );
      assert.equal(idle, "0");
      B(
        `update public.operational_jobs set state = 'running', locked_at = now(), locked_by = 'proof', attempt_count = attempt_count + 1 where id = '${job}';`,
      );
      const details = B(
        `select amount_minor || '|' || currency_code || '|' || refund_scope || '|' || payment_path from public.notification_refund_email('${job}');`,
      );
      assert.match(
        details,
        /^100\|XTS\|partial\|\/client\/payments\/[0-9a-f-]{36}$/,
      );
      const grants = B(
        `select has_function_privilege('authenticated', 'public.notification_refund_email(uuid)', 'execute') || '|' || has_function_privilege('service_role', 'public.notification_refund_email(uuid)', 'execute') || '|' || has_function_privilege('anon', 'public.notification_refund_email(uuid)', 'execute');`,
      );
      assert.equal(grants, "false|true|false");
      return { details };
    },
  );
}

// --- D-B: a booking needs a matching legal matter ---------------------------

// A further saved version of the client's legal matter, naming the area.
function reviseMatter(client, number, area) {
  B(
    `insert into public.intake_revisions (intake_id, revision_number, question_set_id, practice_area_id, description, structured_answers)
       values ('${client.intake}', ${number}, '${booking.questionSet}', ${lit(area)}, 'Synthetic description ${number}', '{}'::jsonb);`,
  );
}

const requestsOfIntake = (client) =>
  B(
    `select count(*) from public.consultation_requests where intake_id = '${client.intake}';`,
  );

const referralsOfIntake = (client) =>
  B(
    `select count(*) from public.referrals where intake_id = '${client.intake}';`,
  );

function referralLine(client, key, fn = "referral_create_filtered") {
  const extra = fn === "referral_create_filtered" ? ", null, null, null" : "";
  return as(
    "authenticated",
    client.auth,
    `select outcome || '|' || coalesce(referral_id::text, '') from public.${fn}('${client.intake}', '${booking.attorney}', '${booking.J[key]}', null, 'scheduled', 'any', 1${extra});`,
    { db: BOOKING_DB, commit: true },
  );
}

async function matchChecks() {
  await check(
    "MIG-9 the booking matter migration follows migration 130, its bytes are the pinned bytes, it is registered (sequence 131, depending on 130, the Program work item and decision, a valid lifecycle) and it applies without notices; before it, a legal matter in a practice area the attorney is not approved for was booked (the defect)",
    () => {
      const own = booking.match;
      assert.ok(own, `${MATCH} was applied`);
      assert.equal(own.sha256, MATCH_SHA256);
      assert.equal(own.registration.sequence, MATCH_SEQUENCE);
      assert.deepEqual(own.notices, []);
      assert.equal(booking.matchBefore, "created");
      return { ...own.registration, before: booking.matchBefore };
    },
  );
  await check(
    "MAT-1 request_create refuses, with not_available and the problem practice_area_mismatch and nothing written, a legal matter whose latest saved version names a practice area the attorney is not approved for in the jurisdiction, names none (not sure), or that has no saved version, including one whose earlier version matched",
    () => {
      const other = bookingClient(booking.otherArea);
      const unsure = bookingClient(null);
      const unsaved = bookingClient(undefined);
      const moved = bookingClient(booking.area);
      reviseMatter(moved, 2, booking.otherArea);
      const lines = {
        other: requestLine(other, "S", "instant"),
        unsure: requestLine(unsure, "H", "instant"),
        unsaved: requestLine(unsaved, "S", "scheduled", soonSlot(600)),
        moved: requestLine(moved, "H", "scheduled", soonSlot(660)),
      };
      for (const [name, line] of Object.entries(lines)) {
        assert.equal(line, "not_available||practice_area_mismatch", name);
      }
      for (const client of [other, unsure, unsaved, moved]) {
        assert.equal(requestsOfIntake(client), "0");
      }
      assert.equal(
        B(
          `select count(*) from public.slot_holds as h join public.consultation_requests as r on r.id = h.consultation_request_id where r.intake_id in ('${unsaved.intake}', '${moved.intake}');`,
        ),
        "0",
      );
      return lines;
    },
  );
  await check(
    "MAT-2 request_create accepts a legal matter whose latest saved version names a practice area the attorney is approved for in the jurisdiction, including one whose earlier version did not match; every Request created after the migration (scheduled and Talk Now) had a matching matter",
    () => {
      const matched = bookingClient(booking.area);
      const corrected = bookingClient(booking.otherArea);
      reviseMatter(corrected, 2, booking.area);
      const lines = {
        matched: requestLine(matched, "S", "scheduled", soonSlot(720)).split(
          "|",
        )[0],
        corrected: requestLine(
          corrected,
          "H",
          "scheduled",
          soonSlot(540),
        ).split("|")[0],
      };
      assert.deepEqual(lines, { matched: "created", corrected: "created" });
      assert.equal(requestsOfIntake(matched), "1");
      assert.equal(requestsOfIntake(corrected), "1");
      for (const request of Object.values(booking.requests.after)) {
        assert.ok(request.id, "created after the migration");
      }
      return lines;
    },
  );
  await check(
    "MAT-3 referral_create_filtered and the legacy referral_create refuse, with not_available and no Referral written, a legal matter that does not match the attorney in the jurisdiction, and record one that does",
    () => {
      const other = bookingClient(booking.otherArea);
      const unsure = bookingClient(null);
      const matched = bookingClient(booking.area);
      const refused = {
        filtered: referralLine(other, "S"),
        legacy: referralLine(other, "S", "referral_create"),
        unsure: referralLine(unsure, "H"),
      };
      assert.deepEqual(refused, {
        filtered: "not_available|",
        legacy: "not_available|",
        unsure: "not_available|",
      });
      assert.equal(referralsOfIntake(other), "0");
      assert.equal(referralsOfIntake(unsure), "0");
      const accepted = referralLine(matched, "S");
      assert.match(accepted, /^created\|[0-9a-f-]{36}$/);
      assert.equal(referralsOfIntake(matched), "1");
      return { refused, accepted: accepted.split("|")[0] };
    },
  );
  await check(
    "MAT-4 client_booking_matter_matches answers, of the given ids (1 to 50), only the calling client's own open legal matters that match the attorney in the jurisdiction now; nothing for another client's, a closed or draft matter, an empty or oversized list, or anon; booking_matter_matches is executable by no API role",
    () => {
      const client = bookingClient(booking.area);
      const second = uid();
      const closed = uid();
      const draft = uid();
      const mismatched = uid();
      B(
        `insert into public.intakes (id, client_id, state) values ('${second}', '${client.client}', 'active'), ('${draft}', '${client.client}', 'draft'), ('${mismatched}', '${client.client}', 'submitted');
         insert into public.intakes (id, client_id, state, closed_at) values ('${closed}', '${client.client}', 'closed', now());
         insert into public.intake_revisions (intake_id, revision_number, question_set_id, practice_area_id, description, structured_answers) values
           ('${second}', 1, '${booking.questionSet}', '${booking.area}', 'Synthetic', '{}'::jsonb),
           ('${closed}', 1, '${booking.questionSet}', '${booking.area}', 'Synthetic', '{}'::jsonb),
           ('${draft}', 1, '${booking.questionSet}', '${booking.area}', 'Synthetic', '{}'::jsonb),
           ('${mismatched}', 1, '${booking.questionSet}', '${booking.otherArea}', 'Synthetic', '{}'::jsonb);`,
      );
      const stranger = bookingClient(booking.area);
      const ids = [
        client.intake,
        second,
        closed,
        draft,
        mismatched,
        stranger.intake,
      ];
      const array = `array[${ids.map((id) => `'${id}'`).join(", ")}]::uuid[]`;
      const ask = (who, list, key = "S") =>
        as(
          "authenticated",
          who.auth,
          `select count(*) || ':' || coalesce(string_agg(intake_id::text, ',' order by intake_id), '') from public.client_booking_matter_matches('${booking.attorney}', '${booking.J[key]}', ${list});`,
          { db: BOOKING_DB },
        );
      const answered = ask(client, array);
      assert.equal(answered, `2:${[client.intake, second].sort().join(",")}`);
      assert.equal(ask(stranger, array), `1:${stranger.intake}`);
      assert.equal(ask(client, "array[]::uuid[]"), "0:");
      const oversized = `array[${Array.from({ length: 51 }, (_, k) => (k === 0 ? `'${client.intake}'` : `'${uid()}'`)).join(", ")}]::uuid[]`;
      assert.equal(ask(client, oversized), "0:");
      const grants = B(
        `select has_function_privilege('authenticated', 'public.client_booking_matter_matches(uuid, uuid, uuid[])', 'execute') || '|' || has_function_privilege('anon', 'public.client_booking_matter_matches(uuid, uuid, uuid[])', 'execute') || '|' || has_function_privilege('service_role', 'public.client_booking_matter_matches(uuid, uuid, uuid[])', 'execute') || '|' || has_function_privilege('authenticated', 'public.booking_matter_matches(uuid, uuid, uuid, timestamptz)', 'execute') || '|' || has_function_privilege('anon', 'public.booking_matter_matches(uuid, uuid, uuid, timestamptz)', 'execute') || '|' || has_function_privilege('service_role', 'public.booking_matter_matches(uuid, uuid, uuid, timestamptz)', 'execute');`,
      );
      assert.equal(grants, "true|false|false|false|false|false");
      return { answered: answered.split(":")[0], grants };
    },
  );
}

// --- F6: the attorney's preferred time zone ------------------------------------

// The booking attorney's own request (aal2, session A); committed when asked.
const zoneOf = (session = booking.sessionA) =>
  asAttorney(
    session,
    "select coalesce((select coalesce(timezone_name, '<none>') from public.attorney_time_zone()), '<no row>');",
  );
const setZone = (zone, onlyIfUnset, session = booking.sessionA) =>
  asAttorney(
    session,
    `select public.attorney_set_time_zone(${zone === null ? "null" : lit(zone)}, ${onlyIfUnset === null ? "null" : onlyIfUnset});`,
    true,
  );

async function zoneChecks() {
  await check(
    "MIG-10 the time-zone migration follows migration 131, its bytes are the pinned bytes, it is registered (sequence 132, depending on 131, the Program work item and decision, a valid lifecycle) and it applies without notices",
    () => {
      const own = booking.zone;
      assert.ok(own, `${ZONE} was applied`);
      assert.equal(own.sha256, ZONE_SHA256);
      assert.equal(own.registration.sequence, ZONE_SEQUENCE);
      assert.deepEqual(own.notices, []);
      return own.registration;
    },
  );
  await check(
    "TZ-1 an attorney with no preference reads none; the browser's zone saved automatically (only if unset) is recorded once and never replaces a preference; a chosen zone replaces it, the same zone again is unchanged, and each change is audited with the zone before and after; availability rules keep their own zone",
    () => {
      const rulesBefore = B(
        `select string_agg(distinct timezone_name, ',') from public.availability_rules where attorney_id = '${booking.attorney}';`,
      );
      const auditOf = () =>
        B(
          `select count(*) || ':' || coalesce(string_agg(coalesce(before_snapshot ->> 'timezone_name', '-') || '>' || (after_snapshot ->> 'timezone_name') || '/' || (after_snapshot ->> 'automatic'), ',' order by occurred_at), '') from public.audit_events where action_code = 'attorney_time_zone.set' and resource_id = '${booking.attorney}';`,
        );
      const steps = {
        none: zoneOf(),
        automatic: setZone("America/Denver", true),
        afterAutomatic: zoneOf(),
        automaticAgain: setZone("America/Phoenix", true),
        keptPreference: zoneOf(),
        chosen: setZone("America/Phoenix", false),
        afterChosen: zoneOf(),
        same: setZone("America/Phoenix", false),
      };
      assert.deepEqual(steps, {
        none: "<none>",
        automatic: "applied",
        afterAutomatic: "America/Denver",
        automaticAgain: "unchanged",
        keptPreference: "America/Denver",
        chosen: "applied",
        afterChosen: "America/Phoenix",
        same: "unchanged",
      });
      assert.equal(
        auditOf(),
        "2:->America/Denver/true,America/Denver>America/Phoenix/false",
      );
      assert.equal(
        B(
          `select string_agg(distinct timezone_name, ',') from public.availability_rules where attorney_id = '${booking.attorney}';`,
        ),
        rulesBefore,
      );
      return steps;
    },
  );
  await check(
    "TZ-2 a zone that is not a pg_timezone_names name is invalid and records nothing: an unknown name, a fixed offset, an abbreviation, surrounding space, empty, over 64 characters, null, or a missing only-if-unset flag",
    () => {
      const refused = {};
      for (const zone of [
        "Mars/Olympus",
        "+07:00",
        "UTC+7",
        " America/Denver",
        "",
        "A".repeat(65),
        null,
      ]) {
        refused[String(zone).slice(0, 16)] = setZone(zone, false);
      }
      refused.flag = setZone("America/Denver", null);
      for (const [zone, outcome] of Object.entries(refused)) {
        assert.equal(outcome, "invalid", zone);
      }
      assert.equal(zoneOf(), "America/Phoenix");
      return refused;
    },
  );
  await check(
    "TZ-3 no one sets or reads another attorney's preference: the functions take no attorney id and act on the caller's own profile only; a client is denied and reads no row; anon and service_role cannot execute them; no API role can read or write the table directly; both functions are security definer with the pinned search_path; at single-factor assurance an enrolled attorney is denied",
    () => {
      const other = bookingAccount();
      const otherProfile = uid();
      B(
        `insert into public.attorney_profiles (id, user_id, profile_state, display_name, years_experience) values ('${otherProfile}', '${other.user}', 'approved', 'Noa Synthetic', 3);
         insert into public.attorney_time_zones (attorney_id, timezone_name) values ('${otherProfile}', 'America/New_York');`,
      );
      const client = bookingClient(booking.area);
      const asClient = (statement) =>
        as("authenticated", client.auth, statement, {
          db: BOOKING_DB,
          aal: "aal2",
          commit: true,
        });
      const answers = {
        clientSet: asClient(
          "select public.attorney_set_time_zone('America/Chicago', false);",
        ),
        clientRead: asClient(
          "select count(*) from public.attorney_time_zone();",
        ),
        ownAfterOther: setZone("America/Chicago", false),
        directRead: as(
          "authenticated",
          booking.attorneyAccount.auth,
          "select count(*) from public.attorney_time_zones;",
          { db: BOOKING_DB, aal: "aal2" },
        ),
        directUpdate: as(
          "authenticated",
          booking.attorneyAccount.auth,
          `update public.attorney_time_zones set timezone_name = 'UTC' where attorney_id = '${otherProfile}';`,
          { db: BOOKING_DB, aal: "aal2" },
        ),
        directInsert: as(
          "authenticated",
          client.auth,
          `insert into public.attorney_time_zones (attorney_id, timezone_name) values ('${otherProfile}', 'UTC');`,
          { db: BOOKING_DB, aal: "aal2" },
        ),
        aal1: as(
          "authenticated",
          booking.attorneyAccount.auth,
          "select public.attorney_set_time_zone('America/Denver', false);",
          { db: BOOKING_DB, aal: "aal1", commit: true },
        ),
      };
      assert.deepEqual(answers, {
        clientSet: "denied",
        clientRead: "0",
        ownAfterOther: "applied",
        directRead: "ERROR 42501",
        directUpdate: "ERROR 42501",
        directInsert: "ERROR 42501",
        aal1: "denied",
      });
      assert.equal(
        B(
          `select timezone_name from public.attorney_time_zones where attorney_id = '${otherProfile}';`,
        ),
        "America/New_York",
      );
      assert.equal(zoneOf(), "America/Chicago");
      const privileges = B(
        `select string_agg(r || ':' || has_function_privilege(r, f, 'execute'), ',' order by f, r)
         from unnest(array['authenticated', 'anon', 'service_role']) as r,
              unnest(array['public.attorney_set_time_zone(text, boolean)', 'public.attorney_time_zone()']) as f;`,
      );
      assert.equal(
        privileges,
        "anon:false,authenticated:true,service_role:false,anon:false,authenticated:true,service_role:false",
      );
      const table = B(
        `select bool_or(has_table_privilege(r, 'public.attorney_time_zones', 'select, insert, update, delete'))::text from unnest(array['authenticated', 'anon', 'service_role']) as r;`,
      );
      assert.equal(table, "false");
      const settings = B(
        `select string_agg(p.proname || ':' || p.prosecdef || ':' || array_to_string(p.proconfig, ';'), ',' order by p.proname) from pg_proc as p where p.pronamespace = 'public'::regnamespace and p.proname in ('attorney_set_time_zone', 'attorney_time_zone');`,
      );
      assert.match(
        settings,
        /^attorney_set_time_zone:true:search_path=pg_catalog, pg_temp;lock_timeout=3s,attorney_time_zone:true:search_path=pg_catalog, pg_temp$/,
      );
      return answers;
    },
  );
  await check(
    "TZ-4 daylight saving time: every window is expanded from its rule's own IANA zone (scheduling_local_instant, never a fixed offset): a weekly 9:00 rule in America/Denver stays 9:00 local on both sides of 2027-03-14 and 2027-11-07 (16:00 then 15:00 UTC in March, 15:00 then 16:00 UTC in November), an all-day window lasts 23 and 25 hours on those days (no hour duplicated or missing), and America/Phoenix (no daylight saving) stays 16:00 UTC throughout",
    () => {
      const zoned = (zone) => {
        const account = bookingAccount();
        const profile = uid();
        B(
          `insert into public.attorney_profiles (id, user_id, profile_state, display_name, years_experience) values ('${profile}', '${account.user}', 'approved', 'Dst Synthetic', 2);
           insert into public.availability_rules (attorney_id, rule_kind, timezone_name, weekday, local_start_time, local_end_time, effective_from, active)
             values ('${profile}', 'recurring', '${zone}', 6, '09:00', '10:00', '2027-03-01', true), ('${profile}', 'recurring', '${zone}', 7, '09:00', '10:00', '2027-03-01', true);
           insert into public.availability_rules (attorney_id, rule_kind, timezone_name, specific_date, local_start_time, local_end_time, active)
             values ('${profile}', 'one_time', '${zone}', '2027-03-14', '00:00', '24:00', true), ('${profile}', 'one_time', '${zone}', '2027-11-07', '00:00', '24:00', true);`,
        );
        return profile;
      };
      const windows = (profile, from, to) =>
        B(
          `select string_agg(to_char(local_date, 'MM-DD') || ' ' || to_char(window_start at time zone 'UTC', 'HH24:MI') || '+' || extract(epoch from window_end - window_start)::integer / 3600 || 'h', ',' order by window_start) from public.scheduling_expand_availability('${profile}', '${from}', '${to}');`,
        );
      const denver = zoned("America/Denver");
      const phoenix = zoned("America/Phoenix");
      const result = {
        denverMarch: windows(denver, "2027-03-13", "2027-03-14"),
        denverNovember: windows(denver, "2027-11-06", "2027-11-07"),
        phoenixMarch: windows(phoenix, "2027-03-13", "2027-03-14"),
        phoenixNovember: windows(phoenix, "2027-11-06", "2027-11-07"),
      };
      assert.deepEqual(result, {
        denverMarch: "03-13 16:00+1h,03-14 07:00+23h,03-14 15:00+1h",
        denverNovember: "11-06 15:00+1h,11-07 06:00+25h,11-07 16:00+1h",
        phoenixMarch: "03-13 16:00+1h,03-14 07:00+24h,03-14 16:00+1h",
        phoenixNovember: "11-06 16:00+1h,11-07 07:00+24h,11-07 16:00+1h",
      });
      return result;
    },
  );
}

// ---------------------------------------------------------------------------
// The UI/UX reconciliation corrections (CORRECTIONS-SPEC items 1 to 18 and 21
// to 24, migrations 20261220110000, 20261220120000 and 20261220130000), in
// the booking copy after every migration: two more synthetic jurisdictions,
// R (the reservation keys set, the Room closing at the booked end:
// consultation_overrun_seconds 0) and M (also a minimum response time, a
// booking horizon and a Room staying open after the booked end), and one
// attorney of its own per scenario (one Talk Now at a time per attorney).
// ---------------------------------------------------------------------------

// Synthetic development values (never product values).
const CORR_INSTANT_RESERVATION = 300;
const CORR_SCHEDULED_RESERVATION = 900;
const CORR_MINIMUM_RESPONSE = 7200;
const CORR_HORIZON_DAYS = 21;
const CORR_GRACE = 900;
const CORR_SCHEDULING = Object.freeze({
  hold_response_window_seconds: 14400,
  hold_pre_slot_interval_seconds: PRE_SLOT_SECONDS,
  pending_hold_cap: 500,
  minimum_notice_seconds: 600,
  instant_request_response_window_seconds: INSTANT_WINDOW_SECONDS,
  scheduled_request_response_window_seconds: SCHEDULED_WINDOW_SECONDS,
  consultation_join_window_seconds: 600,
});

function corrJurisdiction(
  code,
  extra,
  scheduledAuthorization = "before_attorney_decision",
  // DEV-001 release 6 staging fixes (P2): the money isolation scenarios
  // capture at completion.
  capture = "at_attorney_acceptance",
) {
  const id = uid();
  B(
    `insert into public.jurisdictions (id, code, name, region_type, lifecycle_state) values ('${id}', '${code}', 'Synthetic ${code}', 'synthetic', 'unsupported');
     insert into public.jurisdiction_regulatory_modes (jurisdiction_id, regulatory_mode_id, active_from, approval_status) values ('${id}', '${booking.mode}', now() - interval '1 day', 'synthetic');`,
  );
  bookingPolicy("eligibility", id, BOOKING_ELIGIBILITY);
  bookingPolicy("scheduling", id, { ...CORR_SCHEDULING, ...extra });
  bookingPolicy("referral", id, { outcome_codes: ["synthetic_closed"] });
  bookingPolicy("fee", id, BOOKING_FEE);
  const flow = {
    authorization: "before_attorney_decision",
    capture,
  };
  bookingPolicy(
    "payment_flow",
    id,
    {
      instant: flow,
      scheduled: { ...flow, authorization: scheduledAuthorization },
    },
    booking.mode,
  );
  bookingPolicy(
    "engagement",
    id,
    {
      consultation_creation: "attorney_acceptance",
      engagement_effective: "at_consultation_start",
    },
    booking.mode,
  );
  for (const type of ["payment", "cancellation", "refund"]) {
    bookingPolicy(type, id, {}, booking.mode);
  }
  return id;
}

// A live attorney as the booking world's (licensed in the jurisdictions
// given, available all day every day in AVAILABILITY_ZONE, Talk Now on, 30-
// and 60-minute video offers, approved for the booking world's practice
// area).
function corrAttorney(name, jurisdictions) {
  const account = bookingAccount();
  const profile = uid();
  B(
    `insert into public.attorney_profiles (id, user_id, profile_state, display_name, years_experience) values ('${profile}', '${account.user}', 'approved', ${lit(name)}, 7);
     insert into public.attorney_marketplace_listings (attorney_id, listing_state, changed_at) values ('${profile}', 'live', statement_timestamp());`,
  );
  for (const jurisdiction of jurisdictions) {
    corr.licences += 1;
    const licence = uid();
    const evidence = uid();
    B(
      `insert into public.licenses (id, attorney_id, jurisdiction_id, license_number, reported_status) values ('${licence}', '${profile}', '${jurisdiction}', 'SYN-CORR-LIC-${corr.licences}', 'synthetic-active');
       insert into public.verification_evidence (id, jurisdiction_id, source_type, source_reference, retrieved_at, retrieved_by_user_id, evidence_summary, verification_method, discrepancy_flag)
         values ('${evidence}', '${jurisdiction}', 'synthetic register', 'synthetic entry', now() - interval '1 hour', '${booking.staff.user}', 'synthetic evidence', 'synthetic lookup', false);
       insert into public.verification_evidence_subjects (verification_evidence_id, license_id) values ('${evidence}', '${licence}');
       insert into public.practice_area_authorisations (attorney_id, jurisdiction_id, practice_area_id, status, requested_at, decided_at, effective_from) values ('${profile}', '${jurisdiction}', '${booking.area}', 'authorised', now() - interval '2 days', now() - interval '1 day', now() - interval '1 day');`,
    );
  }
  for (let weekday = 1; weekday <= 7; weekday += 1) {
    B(
      `insert into public.availability_rules (attorney_id, rule_kind, timezone_name, weekday, local_start_time, local_end_time, effective_from, active)
       values ('${profile}', 'recurring', ${lit(AVAILABILITY_ZONE)}, ${weekday}, '00:00', '24:00', current_date - 7, true);`,
    );
  }
  const session = uid();
  B(
    `insert into public.application_sessions (id, user_id, auth_session_reference, started_at, expires_at) values ('${session}', '${account.user}', '${sha256(session)}', now() - interval '1 hour', now() + interval '3 hours');
     insert into public.instant_availability_intents (attorney_id, application_session_id, enabled_at, expires_at)
       values ('${profile}', '${session}', now(), now() + interval '2 hours');
     insert into public.attorney_consultation_offers (attorney_id, modality, duration_minutes, listed_price_minor, currency_code) values ('${profile}', 'synthetic_video', 30, 5000, 'XTS'), ('${profile}', 'synthetic_video', 60, 9000, 'XTS');`,
  );
  return { ...account, profile, session, name };
}

function corrReferral(client, attorney, jurisdiction, requestPath) {
  const referral = uid();
  const evaluation = uid();
  const ordinal = (booking.ordinals.get(client.intake) ?? 0) + 1;
  booking.ordinals.set(client.intake, ordinal);
  const basis =
    requestPath === "scheduled"
      ? `'{"request_path": "scheduled"}'::jsonb`
      : "null";
  const presence = requestPath === "instant" ? "true" : "null";
  const lawyer = attorney.profile;
  B(
    `begin;
     insert into public.referrals (id, intake_id, attorney_id, jurisdiction_id, attempt_ordinal, allocation_method) values ('${referral}', '${client.intake}', '${lawyer}', '${jurisdiction}', ${ordinal}, 'client_selected');
     insert into public.eligibility_evaluations (id, attorney_id, jurisdiction_id, context_type, context_id, evaluated_at, policy_references, result, factor_results, evidence_references, as_of) values ('${evaluation}', '${lawyer}', '${jurisdiction}', 'jurisdiction', null, now(), '[]'::jsonb, 'eligible', '[]'::jsonb, '{}'::jsonb, now());
     insert into public.referral_eligible_pool_entries (referral_id, attorney_id, eligibility_evaluation_id, eligible_as_of) values ('${referral}', '${lawyer}', '${evaluation}', now());
     insert into public.referral_presentations (referral_id, attorney_id, display_position, client_filter_context, narrowing_actor, shown_at) values ('${referral}', '${lawyer}', 1, null, 'platform', now());
     insert into public.bookability_evaluations (attorney_id, eligibility_evaluation_id, context_type, context_id, evaluated_at, as_of, modality, presence_observed, availability_basis, constraint_results, result) values ('${lawyer}', '${evaluation}', 'referral', '${referral}', now(), now(), 'unselected', ${presence}, ${basis}, '[]'::jsonb, 'bookable');
     commit;`,
  );
  return referral;
}

const asCorrClient = (client, statement) =>
  as("authenticated", client.auth, statement, {
    db: BOOKING_DB,
    commit: true,
  });

const asCorrAttorney = (attorney, statement) =>
  as("authenticated", attorney.auth, statement, {
    db: BOOKING_DB,
    aal: "aal2",
    claims: {
      session_id: attorney.session,
      exp: Math.floor(Date.now() / 1000) + 3600,
    },
    commit: true,
  });

// request_create by the client for a new Referral: its line.
function corrLine(client, attorney, jurisdiction, requestPath, options = {}) {
  const { slot = null, duration = 30 } = options;
  const referral = corrReferral(client, attorney, jurisdiction, requestPath);
  return asCorrClient(
    client,
    `select outcome || '|' || coalesce(request_id::text, '') || '|' || coalesce(problem, '') from public.request_create(${lit(referral)}, ${lit(requestPath)}, 'synthetic_video', ${duration}, ${slot === null ? "null" : `${lit(slot)}::timestamptz`}, null::text);`,
  );
}

const corrRow = (request) =>
  JSON.parse(
    B(
      `select json_build_object('id', r.id, 'state', r.state, 'created_at', r.created_at, 'response_deadline_at', r.response_deadline_at, 'hold_expires_at', h.expires_at, 'hold_released_at', h.released_at)::text
       from public.consultation_requests as r
       left join lateral (select x.expires_at, x.released_at from public.slot_holds as x where x.consultation_request_id = r.id order by x.created_at desc limit 1) as h on true
       where r.id = '${request}';`,
    ),
  );

// A real Request through request_create (created), with its client.
function corrRequest(attorney, jurisdiction, requestPath, options = {}) {
  const client = options.client ?? bookingClient(booking.area);
  const line = corrLine(client, attorney, jurisdiction, requestPath, options);
  const [outcome, request] = line.split("|");
  assert.equal(outcome, "created", `request_create: ${line}`);
  return { client, attorney, jurisdiction, ...corrRow(request) };
}

// The client's authorization and the provider's authorization event.
function corrAuthorize(r) {
  const created = asCorrClient(
    r.client,
    `select outcome || '|' || coalesce(payment_transaction_id::text, '') from public.client_authorize_payment(${lit(r.id)});`,
  );
  const [outcome, payment] = created.split("|");
  assert.equal(outcome, "created", `client_authorize_payment: ${created}`);
  const reference = payRef();
  const total = Number(
    B(
      `select total_client_amount_minor from public.fee_calculations where consultation_request_id = '${r.id}';`,
    ),
  );
  const event = bookingEvent("payment_intent.amount_capturable_updated", {
    kind: "authorization_confirmed",
    payment_transaction_id: payment,
    payment_reference: reference,
    amount_minor: total,
    currency_code: "XTS",
  });
  assert.equal(event.processing, "applied", event.line);
  return { payment, reference, total };
}

function corrAccept(r) {
  const line = asCorrAttorney(
    r.attorney,
    `select outcome || '|' || coalesce(consultation_id::text, '') || '|' || coalesce(problem, '') from public.attorney_accept_request(${lit(r.id)});`,
  );
  const [outcome, consultation, problem] = line.split("|");
  return { outcome, consultation, problem, line };
}

// A Talk Now accepted through the real paths: its ready Consultation.
function corrTalkNow(attorney, jurisdiction, duration = 30) {
  const r = corrRequest(attorney, jurisdiction, "instant", { duration });
  corrAuthorize(r);
  const accepted = corrAccept(r);
  assert.equal(accepted.outcome, "accepted", accepted.line);
  return { ...r, consultation: accepted.consultation };
}

// A scheduled Booking confirmed through the real paths.
function corrBooking(attorney, jurisdiction, slot) {
  const r = corrRequest(attorney, jurisdiction, "scheduled", { slot });
  corrAuthorize(r);
  const accepted = corrAccept(r);
  assert.equal(accepted.outcome, "accepted", accepted.line);
  return { ...r, slot, consultation: accepted.consultation };
}

// A start at least the given minutes from now, on a whole minute.
const corrSlot = (minutes) =>
  new Date(
    Math.ceil((Date.now() + minutes * 60000) / 60000) * 60000,
  ).toISOString();
const plus = (timestamp, minutes) =>
  new Date(Date.parse(timestamp) + minutes * 60000).toISOString();

const consultationOf = (id) =>
  JSON.parse(
    B(
      `select json_build_object('state', state, 'outcome_code', outcome_code, 'ended_at', ended_at, 'started_at', started_at)::text from public.consultations where id = '${id}';`,
    ),
  );

const auditsOf = (resource, action) =>
  JSON.parse(
    B(
      `select coalesce(json_agg(json_build_object('reason', reason_code, 'before', before_snapshot, 'after', after_snapshot, 'occurred_at', occurred_at) order by occurred_at, id), '[]'::json)::text from public.audit_events where resource_id = '${resource}' and action_code = ${lit(action)};`,
    ),
  );

// P4 completion (4.5): the client's not-sent reason read ("none" for no row:
// an empty last line would read as the session setup's own output).
const notSentReasonOf = (client, id) =>
  asCorrClient(
    client,
    `select coalesce(string_agg(reason, ','), 'none') from public.client_request_not_sent_reason('${id}');`,
  );

const decisionOf = (r) =>
  asCorrClient(
    r.client,
    `select state || '|' || coalesce(ended_reason, '') from public.client_request_decision('${r.id}');`,
  );

// Owner fixture (triggers bypassed): the proof cannot wait for time to pass.
const corrPlant = (statements) =>
  B(
    `set session_replication_role = replica;\n${statements}\nset session_replication_role = origin;`,
  );

const corr = { licences: 0 };

function seedCorrections() {
  corr.R = corrJurisdiction("SYN_CORR_R", {
    instant_payment_reservation_seconds: CORR_INSTANT_RESERVATION,
    scheduled_payment_reservation_seconds: CORR_SCHEDULED_RESERVATION,
    consultation_overrun_seconds: 0,
  });
  corr.M = corrJurisdiction("SYN_CORR_M", {
    instant_payment_reservation_seconds: CORR_INSTANT_RESERVATION,
    scheduled_payment_reservation_seconds: CORR_SCHEDULED_RESERVATION,
    scheduled_minimum_response_seconds: CORR_MINIMUM_RESPONSE,
    booking_horizon_days: CORR_HORIZON_DAYS,
    consultation_overrun_seconds: CORR_GRACE,
  });
}

async function correctionChecks() {
  for (const [id, name, own, pinned, sequence, before] of [
    [
      "MIG-11",
      "booking and payment lifecycle",
      "life",
      LIFE_SHA256,
      LIFE_SEQUENCE,
      132,
    ],
    [
      "MIG-12",
      "scheduling corrections",
      "sched",
      SCHED_SHA256,
      SCHED_SEQUENCE,
      133,
    ],
    [
      "MIG-13",
      "consultation corrections",
      "cons",
      CONS_SHA256,
      CONS_SEQUENCE,
      134,
    ],
  ]) {
    await check(
      `${id} the ${name} migration follows migration ${before}, its bytes are the pinned bytes, it is registered (sequence ${sequence}, depending on ${before}, the Program work item and decision, a valid lifecycle) and it applies without notices`,
      () => {
        const applied = booking[own];
        assert.ok(applied, `${own} was applied`);
        assert.equal(applied.sha256, pinned);
        assert.equal(applied.registration.sequence, sequence);
        assert.deepEqual(applied.notices, []);
        return applied.registration;
      },
    );
  }
  seedCorrections();
  await check(
    "SEC-4 the added functions (scheduling_optional_parameter, attorney_talk_now_engaged, request_expire_not_sent, scheduling_booking_horizon_end, scheduling_instant_consultation_busy) are security invoker with the pinned search_path and executable by no API role; attorney_requests, attorney_request and client_referral_response_window, recreated with one or two more columns, stay security definer, pinned and executable by authenticated only",
    () => {
      const attributes = (signature) =>
        B(
          `select prosecdef::text || ':' || array_to_string(proconfig, ';') || ':' || has_function_privilege('anon', oid, 'execute')::text || ':' || has_function_privilege('authenticated', oid, 'execute')::text || ':' || has_function_privilege('service_role', oid, 'execute')::text from pg_proc where oid = '${signature}'::regprocedure;`,
        );
      const out = {};
      for (const signature of [
        "public.scheduling_optional_parameter(uuid, text, timestamptz)",
        "public.attorney_talk_now_engaged(uuid, uuid)",
        "public.request_expire_not_sent(public.consultation_requests, text, jsonb)",
        "public.scheduling_booking_horizon_end(uuid, uuid, timestamptz)",
        "public.scheduling_instant_consultation_busy(uuid)",
      ]) {
        out[signature] = attributes(signature);
        assert.equal(
          out[signature],
          "false:search_path=pg_catalog, pg_temp:false:false:false",
          signature,
        );
      }
      for (const signature of [
        "public.attorney_requests()",
        "public.attorney_request(uuid)",
        "public.client_referral_response_window(uuid)",
      ]) {
        out[signature] = attributes(signature);
        assert.equal(
          out[signature],
          "true:search_path=pg_catalog, pg_temp:false:true:false",
          signature,
        );
      }
      return out;
    },
  );
  await check(
    "CFG-1 (items 1, 2, 23 and 24) the scheduling policy's four optional keys are approvable within their bounds and only there: scheduled_ and instant_payment_reservation_seconds and scheduled_minimum_response_seconds 1 to 2592000, booking_horizon_days 1 to 56 (zero, one more, a text or a fraction refused); consultation_overrun_seconds 0 is approvable; scheduling_optional_parameter answers a configured key and null for an unset key, another key or a jurisdiction without it",
    () => {
      const base = { ...CORR_SCHEDULING, consultation_overrun_seconds: 0 };
      const approvable = (extra) =>
        B(
          `select public.policy_parameters_approvable('scheduling', '${corr.R}', ${lit({ ...base, ...extra })}::jsonb)::text;`,
        );
      const out = { base: approvable({}) };
      for (const [key, max] of [
        ["scheduled_payment_reservation_seconds", 2592000],
        ["instant_payment_reservation_seconds", 2592000],
        ["scheduled_minimum_response_seconds", 2592000],
        ["booking_horizon_days", 56],
      ]) {
        out[key] = [1, max, 0, max + 1, String(max), 1.5].map((value) =>
          approvable({ [key]: value }),
        );
        assert.deepEqual(
          out[key],
          ["true", "true", "false", "false", "false", "false"],
          key,
        );
      }
      assert.equal(out.base, "true");
      const read = (jurisdiction, key) =>
        B(
          `select coalesce(public.scheduling_optional_parameter('${jurisdiction}', ${lit(key)}, clock_timestamp())::text, 'null');`,
        );
      out.read = {
        horizon: read(corr.M, "booking_horizon_days"),
        minimum: read(corr.M, "scheduled_minimum_response_seconds"),
        reservation: read(corr.R, "scheduled_payment_reservation_seconds"),
        unset: read(corr.R, "booking_horizon_days"),
        other: read(corr.R, "minimum_notice_seconds"),
        none: read(booking.J.S, "instant_payment_reservation_seconds"),
      };
      assert.deepEqual(out.read, {
        horizon: String(CORR_HORIZON_DAYS),
        minimum: String(CORR_MINIMUM_RESPONSE),
        reservation: String(CORR_SCHEDULED_RESERVATION),
        unset: "null",
        other: "null",
        none: "null",
      });
      return out;
    },
  );
  await check(
    "RES-1 (item 1) with the reservation keys set and a flow that authorizes before the attorney decision, request_create keeps an unpaid scheduled Request and its Hold for the scheduled reservation (the deadline and the Hold's expiry are creation plus the reservation, earlier than the Hold window and the slot start less the pre-slot interval) and an unpaid Talk Now for the instant reservation; the creation audit event records the reservation",
    () => {
      const ada = corrAttorney("Ada Correction", [corr.R]);
      const bea = corrAttorney("Bea Correction", [corr.R]);
      const scheduled = corrRequest(ada, corr.R, "scheduled", {
        slot: corrSlot(60),
      });
      const instant = corrRequest(bea, corr.R, "instant");
      const span = (r) => at(r.response_deadline_at) - at(r.created_at);
      assert.equal(scheduled.state, "slot_held");
      assert.equal(scheduled.response_deadline_at, scheduled.hold_expires_at);
      assert.ok(
        Math.abs(span(scheduled) - CORR_SCHEDULED_RESERVATION * 1000) < 5000,
        String(span(scheduled)),
      );
      assert.equal(instant.state, "created");
      assert.ok(
        Math.abs(span(instant) - CORR_INSTANT_RESERVATION * 1000) < 5000,
        String(span(instant)),
      );
      const created = auditsOf(scheduled.id, "consultation_request.created");
      assert.equal(created.length, 1);
      corr.res = { scheduled, instant };
      return {
        scheduled_seconds: Math.round(span(scheduled) / 1000),
        instant_seconds: Math.round(span(instant) / 1000),
        audit_after: created[0].after,
      };
    },
  );
  await check(
    "RES-2 (item 1) when the payment is confirmed the scheduled Request reaches the attorney and its Hold and deadline are extended once, later only, to the earliest of now plus the scheduled window, now plus the Hold window, the slot start less the pre-slot interval and the quote (here the slot start less the pre-slot interval), both recorded in the audit event; the integrity guards refuse any further move of the deadline or the Hold's expiry",
    () => {
      const { scheduled } = corr.res;
      const before = corrRow(scheduled.id);
      corrAuthorize(scheduled);
      const after = corrRow(scheduled.id);
      assert.equal(after.state, "awaiting_attorney");
      const slotEdge =
        at(soonestHoldSlot(scheduled.id)) - PRE_SLOT_SECONDS * 1000;
      assert.equal(at(after.response_deadline_at), slotEdge);
      assert.equal(after.hold_expires_at, after.response_deadline_at);
      assert.equal(after.hold_released_at, null);
      assert.ok(
        at(after.response_deadline_at) > at(before.response_deadline_at),
      );
      const audit = auditsOf(
        scheduled.id,
        "consultation_request.payment_authorized",
      );
      assert.equal(audit.length, 1);
      assert.equal(
        at(audit[0].before.hold_expires_at),
        at(before.hold_expires_at),
      );
      assert.equal(at(audit[0].after.hold_expires_at), slotEdge);
      assert.equal(at(audit[0].after.response_deadline_at), slotEdge);
      const refused = [
        `update public.consultation_requests set response_deadline_at = response_deadline_at + interval '1 second' where id = '${scheduled.id}';`,
        `update public.consultation_requests set response_deadline_at = response_deadline_at - interval '1 second' where id = '${scheduled.id}';`,
        `update public.slot_holds set expires_at = expires_at - interval '1 second' where consultation_request_id = '${scheduled.id}' and released_at is null;`,
        `update public.slot_holds set expires_at = expires_at + interval '1 second' where consultation_request_id = '${scheduled.id}' and released_at is null;`,
      ].map((statement) => {
        const result = psql(statement, BOOKING_DB);
        return result.status === 0 ? "applied" : sqlstateOf(result.stderr);
      });
      for (const answer of refused) {
        assert.notEqual(answer, "applied");
      }
      assert.deepEqual(corrRow(scheduled.id), after);
      return { refused };
    },
  );
  await check(
    "RW-1 (item 5) client_referral_response_window answers, for the client's own Referral, the reservation the payment step keeps (the path's reservation key, or the response window when it is unset) and, scheduled, the pre-slot interval: R instant, R scheduled and S scheduled (no reservation key)",
    () => {
      const client = bookingClient(booking.area);
      const cal = corrAttorney("Cal Correction", [corr.R]);
      const windowOf = (jurisdiction, path) =>
        asCorrClient(
          client,
          `select request_path || '|' || coalesce(response_window_seconds::text, '-') || '|' || coalesce(payment_reservation_seconds::text, '-') || '|' || coalesce(hold_pre_slot_interval_seconds::text, '-') from public.client_referral_response_window('${corrReferral(client, cal, jurisdiction, path)}');`,
        );
      const out = {
        r_instant: windowOf(corr.R, "instant"),
        r_scheduled: windowOf(corr.R, "scheduled"),
        s_scheduled: windowOf(booking.J.S, "scheduled"),
      };
      assert.deepEqual(out, {
        r_instant: `instant|${INSTANT_WINDOW_SECONDS}|${CORR_INSTANT_RESERVATION}|-`,
        r_scheduled: `scheduled|${SCHEDULED_WINDOW_SECONDS}|${CORR_SCHEDULED_RESERVATION}|${PRE_SLOT_SECONDS}`,
        s_scheduled: `scheduled|${SCHEDULED_WINDOW_SECONDS}|${SCHEDULED_WINDOW_SECONDS}|${PRE_SLOT_SECONDS}`,
      });
      return out;
    },
  );
  await check(
    "MIN-1 (items 2 and 6) with scheduled_minimum_response_seconds set, a scheduled Request whose time left to the attorney at the payment confirmation is shorter is never sent: it ends expired not sent (reason response_time_too_short, the minimum recorded), its Hold is released, its authorization release is requested at once, and the client's decision read answers not_sent",
    () => {
      const dee = corrAttorney("Dee Correction", [corr.M]);
      const r = corrRequest(dee, corr.M, "scheduled", { slot: corrSlot(60) });
      const p = corrAuthorize(r);
      const row = corrRow(r.id);
      assert.equal(row.state, "expired");
      assert.notEqual(row.hold_released_at, null);
      const expired = auditsOf(r.id, "consultation_request.expired");
      assert.equal(expired.length, 1);
      assert.equal(expired[0].reason, "response_time_too_short");
      assert.equal(expired[0].after.not_sent, true);
      assert.equal(
        expired[0].after.minimum_response_seconds,
        CORR_MINIMUM_RESPONSE,
      );
      assert.equal(paymentState(p), "release_pending");
      assert.equal(
        auditsOf(r.id, "consultation_request.payment_authorized").length,
        0,
      );
      assert.equal(decisionOf(r), "expired|not_sent");
      return { reason: expired[0].reason, payment: paymentState(p) };
    },
  );
  await check(
    "MIN-2 (item 2) booking_slot_starts lists, with the minimum set, only starts whose start less the pre-slot interval lies at least the reservation plus the minimum after now; without it (R) the first start only follows the minimum notice",
    () => {
      const eli = corrAttorney("Eli Correction", [corr.R, corr.M]);
      const first = (jurisdiction) =>
        B(
          `select extract(epoch from min(slot_start) - clock_timestamp())::integer from public.booking_slot_starts('${eli.profile}', '${jurisdiction}', 30, clock_timestamp(), clock_timestamp() + interval '1 day', 1000);`,
        );
      const out = { m: Number(first(corr.M)), r: Number(first(corr.R)) };
      const floor =
        PRE_SLOT_SECONDS + CORR_SCHEDULED_RESERVATION + CORR_MINIMUM_RESPONSE;
      assert.ok(out.m >= floor - 5, JSON.stringify(out));
      assert.ok(out.r < floor - 3600, JSON.stringify(out));
      return { ...out, floor };
    },
  );
  await check(
    "HOR-1 (items 13 and 23) the booking horizon: with booking_horizon_days N it ends at the end of the attorney's local day N days after today, in their stored time zone, else their earliest active rule's zone; unset it is now plus 14 days; booking_slot_starts ends there (a start in its last day, none after it)",
    () => {
      const fay = corrAttorney("Fay Correction", [corr.R, corr.M]);
      const gus = corrAttorney("Gus Correction", [corr.M]);
      B(
        `insert into public.attorney_time_zones (attorney_id, timezone_name) values ('${fay.profile}', 'America/Denver');`,
      );
      // One instant (an hour from now, inside the policies' effect) read
      // against the expected end computed independently in SQL.
      const asOf = new Date(Date.now() + 3600000).toISOString();
      const horizon = (attorney, jurisdiction, expected) =>
        B(
          `select (public.scheduling_booking_horizon_end('${attorney.profile}', '${jurisdiction}', ${lit(asOf)}::timestamptz) = ${expected})::text;`,
        );
      const dayEnd = (zone) =>
        `((date_trunc('day', ${lit(asOf)}::timestamptz at time zone '${zone}') + interval '${CORR_HORIZON_DAYS + 1} days') at time zone '${zone}')`;
      const out = {
        stored_zone: horizon(fay, corr.M, dayEnd("America/Denver")),
        rule_zone: horizon(gus, corr.M, dayEnd(AVAILABILITY_ZONE)),
        unset: horizon(
          fay,
          corr.R,
          `${lit(asOf)}::timestamptz + interval '14 days'`,
        ),
      };
      assert.deepEqual(out, {
        stored_zone: "true",
        rule_zone: "true",
        unset: "true",
      });
      const lastEnd = (jurisdiction) =>
        B(
          `select json_build_object('last_end', max(slot_end), 'horizon', public.scheduling_booking_horizon_end('${fay.profile}', '${jurisdiction}', clock_timestamp()))::text from public.booking_slot_starts('${fay.profile}', '${jurisdiction}', 30, clock_timestamp() + interval '13 days', clock_timestamp() + interval '40 days', 1000);`,
        );
      for (const jurisdiction of [corr.M, corr.R]) {
        const read = JSON.parse(lastEnd(jurisdiction));
        assert.ok(at(read.last_end) <= at(read.horizon), JSON.stringify(read));
        assert.ok(
          at(read.last_end) > at(read.horizon) - 86400000,
          JSON.stringify(read),
        );
        out[jurisdiction === corr.M ? "m_starts" : "r_starts"] = read;
      }
      return out;
    },
  );
  await check(
    "PAY-1 (item 3) a client with an unpaid Request (slot_held, not past its Hold) is refused another, with the new outcome payment_pending and that Request's id and nothing written; once it is withdrawn the other is created",
    () => {
      const hal = corrAttorney("Hal Correction", [corr.R]);
      const ivy = corrAttorney("Ivy Correction", [corr.R]);
      const unpaid = corrRequest(hal, corr.R, "scheduled", {
        slot: corrSlot(60),
      });
      const count = () =>
        B(
          `select count(*) from public.consultation_requests where client_id = '${unpaid.client.client}';`,
        );
      const before = count();
      const refused = corrLine(unpaid.client, ivy, corr.R, "instant");
      assert.equal(refused, `payment_pending|${unpaid.id}|`);
      assert.equal(count(), before);
      assert.equal(
        asCorrClient(
          unpaid.client,
          `select outcome from public.request_withdraw('${unpaid.id}');`,
        ),
        "withdrawn",
      );
      const created = corrLine(unpaid.client, ivy, corr.R, "instant");
      assert.equal(created.split("|")[0], "created", created);
      return { refused: refused.split("|")[0], after: "created" };
    },
  );
  await check(
    "TN-C1 (item 4) a client with an open Talk Now (paid, awaiting the attorney) is refused another Talk Now, with any attorney, with the new outcome talk_now_open and that Request's id; a scheduled Request is still created",
    () => {
      const jon = corrAttorney("Jon Correction", [corr.R]);
      const kim = corrAttorney("Kim Correction", [corr.R]);
      const open = corrRequest(jon, corr.R, "instant");
      corrAuthorize(open);
      assert.equal(corrRow(open.id).state, "awaiting_attorney");
      const refused = corrLine(open.client, kim, corr.R, "instant");
      assert.equal(refused, `talk_now_open|${open.id}|`);
      const scheduled = corrLine(open.client, kim, corr.R, "scheduled", {
        slot: corrSlot(120),
      });
      assert.equal(scheduled.split("|")[0], "created", scheduled);
      corr.offered = open;
      return { refused: refused.split("|")[0] };
    },
  );
  await check(
    "OFF-1 and DEC-1 (items 6 and 7) attorney_requests and attorney_request answer offered_at, the instant the Request reached the attorney (its payment confirmation, later than its creation); once offered and past its deadline the Request ends expired and the client's decision read answers expired (not not_sent)",
    () => {
      const r = corr.offered;
      const reached = auditsOf(r.id, "consultation_request.payment_authorized");
      assert.equal(reached.length, 1);
      const listed = JSON.parse(
        asCorrAttorney(
          r.attorney,
          `select coalesce(json_agg(json_build_object('id', request_id, 'offered_at', offered_at, 'created_at', created_at)), '[]'::json)::text from public.attorney_requests();`,
        ),
      );
      const row = listed.find((x) => x.id === r.id);
      assert.ok(row, "listed");
      assert.equal(at(row.offered_at), at(reached[0].occurred_at));
      assert.ok(at(row.offered_at) > at(row.created_at));
      const one = asCorrAttorney(
        r.attorney,
        `select offered_at::text from public.attorney_request('${r.id}');`,
      );
      assert.equal(at(one), at(reached[0].occurred_at));
      corrPlant(
        `update public.consultation_requests set created_at = clock_timestamp() - interval '10 minutes', response_deadline_at = clock_timestamp() - interval '1 second' where id = '${r.id}';`,
      );
      assert.equal(
        B(`select public.request_expire_if_due('${r.id}', false);`),
        "expired",
      );
      assert.equal(decisionOf(r), "expired|expired");
      return {
        offered_after_creation_ms: at(row.offered_at) - at(row.created_at),
      };
    },
  );
  await check(
    "TN-A1 (item 21) one Talk Now at a time per attorney: while an unpaid Talk Now holds the attorney, Available Now is false and another client's Talk Now is refused not_available with the problem talk_now_busy (the instant evaluation records the talk_now factor failing); once the first is withdrawn the other is created (talk_now_free)",
    () => {
      const lea = corrAttorney("Lea Correction", [corr.R]);
      const factor = () =>
        B(
          `select f ->> 'passed' || '|' || (f ->> 'reason') from public.bookability_evaluations as e cross join lateral jsonb_array_elements(e.constraint_results) as f where e.attorney_id = '${lea.profile}' and f ->> 'factor' = 'talk_now' order by e.evaluated_at desc, e.id desc limit 1;`,
        );
      const availableNow = () =>
        B(`select public.discovery_available_now('${lea.profile}')::text;`);
      const out = { free: availableNow() };
      const first = corrRequest(lea, corr.R, "instant");
      out.first_factor = factor();
      out.held = availableNow();
      const other = bookingClient(booking.area);
      out.refused = corrLine(other, lea, corr.R, "instant");
      assert.equal(
        asCorrClient(
          first.client,
          `select outcome from public.request_withdraw('${first.id}');`,
        ),
        "withdrawn",
      );
      out.released = availableNow();
      out.created = corrLine(other, lea, corr.R, "instant").split("|")[0];
      out.created_factor = factor();
      assert.deepEqual(out, {
        free: "true",
        first_factor: "true|talk_now_free",
        held: "false",
        refused: "not_available||talk_now_busy",
        released: "true",
        created: "created",
        created_factor: "true|talk_now_free",
      });
      return out;
    },
  );
  await check(
    "TN-P1 (item 22) the attorney's presence is checked again when the payment is confirmed: a Talk Now whose attorney is no longer bookable then (their Talk Now intent has expired) is never sent: it ends expired not sent (reason attorney_unavailable, the evaluation recorded), its authorization release is requested at once with no capture, the attorney is not notified, and the client's decision read answers not_sent",
    () => {
      const max = corrAttorney("Max Correction", [corr.R]);
      const r = corrRequest(max, corr.R, "instant");
      corrPlant(
        `update public.instant_availability_intents set enabled_at = clock_timestamp() - interval '3 hours', expires_at = clock_timestamp() - interval '1 second' where attorney_id = '${max.profile}';`,
      );
      const p = corrAuthorize(r);
      assert.equal(corrRow(r.id).state, "expired");
      const expired = auditsOf(r.id, "consultation_request.expired");
      assert.equal(expired.length, 1);
      assert.equal(expired[0].reason, "attorney_unavailable");
      assert.equal(expired[0].after.not_sent, true);
      assert.ok(expired[0].after.bookability_evaluation_id);
      assert.equal(paymentState(p), "release_pending");
      const counts = B(
        `select (select count(*) from public.operational_jobs where job_type = 'payment.capture' and subject_id = '${p.payment}') || '|' || (select count(*) from public.notifications where recipient_user_id = '${max.user}');`,
      );
      assert.equal(counts, "0|0");
      assert.equal(decisionOf(r), "expired|not_sent");
      return { problem: expired[0].after.problem, payment: paymentState(p) };
    },
  );
  await check(
    "OVL-1 (item 12) a client's scheduled Request overlapping their own Hold (a paid Request awaiting its attorney) or their confirmed Booking is refused not_available with the problem client_overlap, whatever the attorney; a slot that only touches it is created",
    () => {
      const ned = corrAttorney("Ned Correction", [corr.R]);
      const ora = corrAttorney("Ora Correction", [corr.R]);
      const pam = corrAttorney("Pam Correction", [corr.R]);
      const slot = corrSlot(90);
      const held = corrRequest(ned, corr.R, "scheduled", { slot });
      corrAuthorize(held);
      assert.equal(corrRow(held.id).state, "awaiting_attorney");
      const out = {
        hold: corrLine(held.client, ora, corr.R, "scheduled", {
          slot: plus(slot, 15),
        }),
      };
      const accepted = corrAccept(held);
      assert.equal(accepted.outcome, "accepted", accepted.line);
      out.booking = corrLine(held.client, pam, corr.R, "scheduled", {
        slot: plus(slot, -15),
      });
      out.touching = corrLine(held.client, ora, corr.R, "scheduled", {
        slot: plus(slot, 30),
      }).split("|")[0];
      assert.deepEqual(out, {
        hold: "not_available||client_overlap",
        booking: "not_available||client_overlap",
        touching: "created",
      });
      return out;
    },
  );
  await check(
    "BUSY-1 (items 11 and 24) an accepted Talk Now blocks scheduled time from its creation to its nominal end: scheduling_slot_problem answers consultation_conflict for an overlapping slot, a new Request for it is refused (not_available, consultation_conflict) and no offered window overlaps it; the Room's stay after the booked end (the overrun, here 900 seconds) is not busy time: a slot starting at the nominal end is free and offered",
    () => {
      const quinn = corrAttorney("Quinn Correction", [corr.M]);
      const talk = corrTalkNow(quinn, corr.M);
      const timing = JSON.parse(
        B(
          `select json_build_object('nominal', public.consultation_nominal_end('${talk.consultation}'), 'closes', t.closes_at, 'opens', t.opens_at)::text from public.consultation_timing('${talk.consultation}', clock_timestamp()) as t;`,
        ),
      );
      assert.equal(at(timing.closes) - at(timing.nominal), CORR_GRACE * 1000);
      const problem = (start) =>
        B(
          `select coalesce(public.scheduling_slot_problem('${quinn.profile}', ${lit(start)}::timestamptz, ${lit(start)}::timestamptz + interval '30 minutes', '${corr.M}'), 'free');`,
        );
      const out = {
        overlapping: problem(plus(timing.nominal, -10)),
        at_nominal_end: problem(timing.nominal),
        request: corrLine(
          bookingClient(booking.area),
          quinn,
          corr.M,
          "scheduled",
          {
            slot: plus(timing.nominal, -10),
          },
        ),
      };
      const windows = JSON.parse(
        B(
          `select coalesce(json_agg(json_build_array(window_start, window_end) order by window_start), '[]'::json)::text from public.scheduling_offered_windows('${quinn.profile}', '${corr.M}', 1000);`,
        ),
      );
      out.overlaps_busy = windows.some(
        ([start, end]) =>
          at(start) < at(timing.nominal) && at(end) > at(timing.opens),
      );
      out.offers_nominal_end = windows.some(
        ([start, end]) =>
          at(start) <= at(timing.nominal) &&
          at(end) >= at(timing.nominal) + 30 * 60000,
      );
      assert.deepEqual(out, {
        overlapping: "consultation_conflict",
        at_nominal_end: "free",
        request: "not_available||consultation_conflict",
        overlaps_busy: false,
        offers_nominal_end: true,
      });
      return out;
    },
  );
  await check(
    "BUSY-2 (item 11) the attorney's acceptance of a held slot that a Talk Now accepted since then overlaps is refused not_bookable with the problem consultation_conflict, and nothing is booked",
    () => {
      const rae = corrAttorney("Rae Correction", [corr.R]);
      const held = corrRequest(rae, corr.R, "scheduled", {
        slot: corrSlot(15),
      });
      corrAuthorize(held);
      assert.equal(corrRow(held.id).state, "awaiting_attorney");
      corrTalkNow(rae, corr.R);
      const refused = corrAccept(held);
      assert.equal(
        `${refused.outcome}|${refused.problem}`,
        "not_bookable|consultation_conflict",
      );
      assert.equal(corrRow(held.id).state, "awaiting_attorney");
      assert.equal(
        B(
          `select count(*) from public.consultations where consultation_request_id = '${held.id}';`,
        ),
        "0",
      );
      return { refused: refused.outcome, problem: refused.problem };
    },
  );
  await check(
    "WIN-1 (item 16) a Talk Now accepted before the attorney's next confirmed Booking has its window closed at that Booking's start, and consultation_start refuses it (window_passed, booking_next) while its whole duration from now would overlap the Booking",
    () => {
      const sam = corrAttorney("Sam Correction", [corr.R]);
      const booked = corrBooking(sam, corr.R, corrSlot(25));
      const talk = corrTalkNow(sam, corr.R, 60);
      const closes = B(
        `select closes_at::text from public.consultation_timing('${talk.consultation}', clock_timestamp());`,
      );
      assert.equal(at(closes), at(booked.slot));
      const started = asCorrAttorney(
        sam,
        `select outcome || '|' || coalesce(problem, '') from public.consultation_start('${talk.consultation}');`,
      );
      assert.equal(started, "window_passed|booking_next");
      assert.equal(consultationOf(talk.consultation).state, "ready");
      corr.win = { sam, booked, talk };
      return { started };
    },
  );
  await check(
    "CAN-1 (item 15) once a scheduled Consultation's booked start has passed (and before its end) neither participant can cancel it: start_passed, nothing changed (still scheduled or ready, the Booking confirmed); the instant (Talk Now) path is unchanged: its client cancels the ready Talk Now",
    () => {
      const { sam, booked, talk } = corr.win;
      corrPlant(
        `update public.bookings set starts_at = clock_timestamp() - interval '5 minutes', ends_at = clock_timestamp() + interval '25 minutes' where consultation_id = '${booked.consultation}';`,
      );
      const cancel = (asWho, consultation) =>
        asWho(
          `select outcome from public.consultation_cancel('${consultation}');`,
        );
      const before = consultationOf(booked.consultation).state;
      const out = {
        client: cancel(
          (q) => asCorrClient(booked.client, q),
          booked.consultation,
        ),
        attorney: cancel((q) => asCorrAttorney(sam, q), booked.consultation),
      };
      out.state_unchanged =
        consultationOf(booked.consultation).state === before;
      out.booking = B(
        `select status from public.bookings where consultation_id = '${booked.consultation}';`,
      );
      out.instant = cancel(
        (q) => asCorrClient(talk.client, q),
        talk.consultation,
      );
      assert.deepEqual(out, {
        client: "start_passed",
        attorney: "start_passed",
        state_unchanged: true,
        booking: "confirmed",
        instant: "cancelled",
      });
      return out;
    },
  );
  await check(
    "END-1 (items 14 and 24) the attorney's End before the nominal end answers early and changes nothing, and consultation_end_early records it (completed, early_by_agreement); with the Room closing at the booked end (consultation_overrun_seconds 0), at the nominal end consultation_end_early answers not_early and consultation_end records the normal completion",
    () => {
      const tom = corrAttorney("Tom Correction", [corr.R]);
      const end = (c) =>
        asCorrAttorney(
          tom,
          `select outcome || '|' || coalesce(problem, '') from public.consultation_end('${c}');`,
        );
      const early = (c) =>
        asCorrAttorney(
          tom,
          `select outcome || '|' || coalesce(problem, '') from public.consultation_end_early('${c}');`,
        );
      const first = corrTalkNow(tom, corr.R);
      corrPlant(
        `update public.consultations set state = 'live', started_at = clock_timestamp() where id = '${first.consultation}';`,
      );
      const out = { before_end: end(first.consultation) };
      out.unchanged = consultationOf(first.consultation);
      out.end_early = early(first.consultation);
      out.early_row = consultationOf(first.consultation).outcome_code;
      const second = corrTalkNow(tom, corr.R);
      corrPlant(
        `update public.consultations set state = 'live', created_at = clock_timestamp() - interval '31 minutes', started_at = clock_timestamp() - interval '30 minutes 1 second' where id = '${second.consultation}';`,
      );
      out.window_closed = B(
        `select (closes_at <= clock_timestamp())::text from public.consultation_timing('${second.consultation}', clock_timestamp());`,
      );
      out.not_early = early(second.consultation);
      out.at_nominal_end = end(second.consultation);
      out.normal_row = consultationOf(second.consultation).outcome_code;
      assert.equal(out.unchanged.state, "live");
      assert.equal(out.unchanged.ended_at, null);
      delete out.unchanged;
      assert.deepEqual(out, {
        before_end: "early|",
        end_early: "completed|",
        early_row: "early_by_agreement",
        window_closed: "true",
        not_early: "not_early|",
        at_nominal_end: "completed|",
        normal_row: "normal",
      });
      return out;
    },
  );
}

// The slot of a Request's latest Hold.
const soonestHoldSlot = (request) =>
  B(
    `select slot_start_at::text from public.slot_holds where consultation_request_id = '${request}' order by created_at desc limit 1;`,
  );

// --- r6fix-2: the retest corrections (20261220140000) ------------------------

// One refund Rosuno did not request, reported by the provider's three events
// (one refund reference), then the first event replayed: the answers and the
// payment's exceptions.
function repeatedRefund(p) {
  const reference = `re_syn${uid().replaceAll("-", "").slice(0, 20)}`;
  const observation = {
    kind: "refund_observed",
    payment_reference: p.reference,
    refund_reference: reference,
    amount_minor: 200,
    currency_code: "XTS",
    provider_status: "succeeded",
    amount_received_minor: p.total,
  };
  const events = ["refund.created", "refund.updated", "charge.refund.updated"];
  const answers = events.map((type) => bookingEvent(type, observation));
  const replayed = as(
    "service_role",
    null,
    `select outcome || '|' || coalesce(processing_state, '') from public.payment_record_provider_event('stripe', ${lit(answers[0].id)}, 'refund.created', now(), ${lit(`sha256:${sha256(answers[0].id)}`)}, ${lit(observation)}::jsonb);`,
    { db: BOOKING_DB, commit: true },
  );
  return {
    reference,
    answers: answers.map((event) => event.processing),
    replayed,
    exceptions: exceptionsOfPayment(p),
    refunded: B(
      `select amount_refunded_minor from public.payment_transactions where id = '${p.payment}';`,
    ),
  };
}

// The identity provider's email columns and identities, in this copy only.
function emailIdentities() {
  if (booking.identities) {
    return;
  }
  B(
    `alter table auth.users
       add column email text,
       add column email_confirmed_at timestamptz,
       add column email_change text default '',
       add column email_change_sent_at timestamptz,
       add column phone text,
       add column phone_confirmed_at timestamptz,
       add column phone_change text default '',
       add column phone_change_sent_at timestamptz;
     create table auth.identities (
       id uuid primary key default gen_random_uuid(),
       provider_id text not null,
       user_id uuid not null references auth.users (id) on delete cascade,
       identity_data jsonb not null,
       provider text not null,
       created_at timestamptz default now(),
       updated_at timestamptz default now(),
       unique (provider_id, provider)
     );`,
  );
  booking.identities = true;
}

// An attorney without a profile name whose account email was confirmed (and
// its identity last updated) `ago` ago.
function namelessAttorney(email, ago) {
  emailIdentities();
  const account = bookingAccount();
  const profile = uid();
  B(
    `update auth.users set email = ${lit(email)}, email_confirmed_at = now() - interval '${ago}' where id = '${account.auth}';
     insert into auth.identities (provider_id, user_id, identity_data, provider, created_at, updated_at)
       values ('${account.auth}', '${account.auth}', ${lit(JSON.stringify({ sub: account.auth, email }))}, 'email', now() - interval '40 days', now() - interval '${ago}');
     insert into public.attorney_profiles (id, user_id, profile_state, display_name) values ('${profile}', '${account.user}', 'approved', null);`,
  );
  return { account, profile, email };
}

function resetStaff(capabilities) {
  const account = bookingAccount();
  B(
    `insert into public.staff_profiles (user_id, staff_state) values ('${account.user}', 'active');
     ${capabilities
       .map(
         (capability) =>
           `insert into public.capability_grants (id, user_id, capability_code, granted_by_user_id, jurisdiction_id, granted_at, expires_at, revoked_at) values ('${uid()}', '${account.user}', ${lit(capability)}, '${account.user}', null, now() - interval '1 day', null, null);`,
       )
       .join("\n")}`,
  );
  return account;
}

const authenticatorDocument = (staff, attorney, aal = "aal2") =>
  as(
    "authenticated",
    staff.auth,
    `select case when d is null then 'null' else jsonb_build_object('name', d -> 'display_name', 'current', d -> 'account_current_email', 'settled', d -> 'account_email')::text end from public.staff_attorney_authenticator('${attorney.profile}') as d;`,
    { db: BOOKING_DB, aal },
  );

async function retestChecks() {
  await check(
    `MIG-14 the retest corrections migration follows migration 135, its bytes are the pinned bytes, it is registered (sequence ${RETEST_SEQUENCE}, depending on 135, the Program work item and decision, a valid lifecycle) and it applies without notices`,
    () => {
      const applied = booking.retest;
      assert.ok(applied, "retest was applied");
      assert.equal(applied.sha256, RETEST_SHA256);
      assert.equal(applied.registration.sequence, RETEST_SEQUENCE);
      assert.deepEqual(applied.notices, []);
      return applied.registration;
    },
  );
  await check(
    "D5-2 the authenticator-reset document answers the account's current email for an attorney without a profile name, as a field of its own: an email changed 2 days ago is the current email while the settled recovery contact stays empty (its 30-day rule unchanged); a settled email is both; the document (and the email) is still answered to a reset_attorney_authenticator holder at aal2 only",
    () => {
      const recent = namelessAttorney(
        "synthetic-recent@example.invalid",
        "2 days",
      );
      const settled = namelessAttorney(
        "synthetic-settled@example.invalid",
        "40 days",
      );
      const holder = resetStaff(["reset_attorney_authenticator"]);
      const other = resetStaff(["manage_financial_operations"]);
      const read = (staff, attorney, aal) =>
        JSON.parse(authenticatorDocument(staff, attorney, aal));
      assert.deepEqual(read(holder, recent), {
        name: null,
        current: recent.email,
        settled: null,
      });
      assert.deepEqual(read(holder, settled), {
        name: null,
        current: settled.email,
        settled: settled.email,
      });
      assert.equal(read(holder, recent, "aal1"), null);
      assert.equal(read(other, recent), null);
      assert.equal(
        as(
          "authenticated",
          recent.account.auth,
          `select coalesce(public.staff_attorney_authenticator('${recent.profile}')::text, 'null');`,
          { db: BOOKING_DB, aal: "aal2" },
        ),
        "null",
      );
      assert.equal(
        as(
          "anon",
          null,
          `select public.staff_attorney_authenticator('${recent.profile}');`,
          { db: BOOKING_DB },
        ),
        "ERROR 42501",
      );
      return { recent: read(holder, recent), settled: read(holder, settled) };
    },
  );
  await check(
    "REF-4 one refund Rosuno did not request opens one critical unexpected_provider_refund exception: before the migration its three provider events (refund.created, refund.updated, charge.refund.updated) opened three; now the first answers contradiction, the later events no_effect and a replay adds nothing; another unrequested refund of the same payment still opens its own; nothing is refunded",
    () => {
      assert.deepEqual(booking.duplicateBefore.answers, [
        "contradiction",
        "contradiction",
        "contradiction",
      ]);
      assert.deepEqual(booking.duplicateBefore.exceptions, [
        ["unexpected_provider_refund", "critical"],
        ["unexpected_provider_refund", "critical"],
        ["unexpected_provider_refund", "critical"],
      ]);
      const p = capturedBooking(840);
      const once = repeatedRefund(p);
      assert.deepEqual(once.answers, [
        "contradiction",
        "no_effect",
        "no_effect",
      ]);
      assert.equal(once.replayed.split("|")[0], "duplicate", once.replayed);
      assert.deepEqual(once.exceptions, [
        ["unexpected_provider_refund", "critical"],
      ]);
      assert.equal(once.refunded, "0");
      assert.equal(paymentState(p), "captured");
      const again = repeatedRefund(p);
      assert.deepEqual(again.answers, [
        "contradiction",
        "no_effect",
        "no_effect",
      ]);
      assert.deepEqual(again.exceptions, [
        ["unexpected_provider_refund", "critical"],
        ["unexpected_provider_refund", "critical"],
      ]);
      return {
        before: booking.duplicateBefore.answers,
        after: once.answers,
        replayed: once.replayed,
      };
    },
  );
}

// ---------------------------------------------------------------------------
// DEV-001 release 6 staging fixes, phase P4: the complete scheduling model
// (migrations 20261221010000 onward), in the booking copy after every
// migration. Every value is a synthetic development value.
// ---------------------------------------------------------------------------

// The functions P4 replaces, copied before the first P4 migration into the
// schema "legacy" (their calls to each other rewritten to the copies), so
// the proof compares today's answers with the replaced ones, every P4 key
// unset.
const LEGACY_FUNCTIONS = Object.freeze([
  // Step 3 (20261221030000).
  "scheduling_slot_problem",
  "decision_slot_problem",
  "scheduling_offered_windows",
  "booking_slot_starts",
  "request_slot_starts",
  "attorney_schedule_calendar",
  // Step 4 (20261221040000).
  "discovery_available_now",
  "consultation_timing",
  "attorney_instant_status",
]);

function legacySnapshot() {
  B("create schema legacy;");
  if (LEGACY_FUNCTIONS.length === 0) {
    return;
  }
  const definitions = B(
    `select string_agg(pg_get_functiondef(p.oid), E'\n;\n' order by p.proname, p.oid)
     from pg_proc as p join pg_namespace as n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.proname = any (${lit(`{${LEGACY_FUNCTIONS.join(",")}}`)}::text[]);`,
  );
  let copied = definitions.replace(
    /CREATE OR REPLACE FUNCTION public\./g,
    "CREATE OR REPLACE FUNCTION legacy.",
  );
  for (const name of LEGACY_FUNCTIONS) {
    copied = copied.replace(
      new RegExp(`public\\.${name}\\(`, "g"),
      `legacy.${name}(`,
    );
  }
  B(`${copied};`);
  // The copies are read by the proof only (this disposable database), as the
  // API roles read the originals.
  B(
    "grant usage on schema legacy to authenticated; grant execute on all functions in schema legacy to authenticated;",
  );
}

// The scheduling model's policy as read (one jurisdiction, now).
const modelPolicy = (jurisdiction) =>
  JSON.parse(
    B(
      `select row_to_json(m)::text from public.scheduling_model_policy('${jurisdiction}', now()) as m;`,
    ),
  );

// Every P4 scheduling key at its reference value (spec section 7; synthetic
// development values here).
const P4_FULL = Object.freeze({
  preparation_buffer_seconds: 300,
  recovery_buffer_seconds: 600,
  start_grid_minutes: 15,
  capture_verification_seconds: 600,
  scheduled_response_hours: {
    mon: [["08:00", "20:00"]],
    tue: [["08:00", "20:00"]],
    wed: [["08:00", "20:00"]],
    thu: [["08:00", "20:00"]],
    fri: [["08:00", "20:00"]],
  },
  model_s_target_share_percent: 50,
  model_s_overnight_floor_seconds: 43200,
  model_s_overnight_working_cap_seconds: 3600,
  scheduled_minimum_response_seconds: 600,
  attorney_preparation_buffer_options_seconds: [600, 0, 300],
  attorney_recovery_buffer_options_seconds: [300, 600],
  attorney_minimum_notice_options_seconds: [2700, 3600],
});

async function p4KeyChecks() {
  for (const m of P4_MIGRATIONS) {
    await check(
      `${m.id} the P4 ${m.what} migration follows its predecessor, its bytes are the pinned bytes, it is registered (sequence ${m.sequence}, the Program work item and decision, a valid lifecycle) and it applies without notices`,
      () => {
        const applied = booking.p4[m.key];
        assert.ok(applied, `${m.file} was applied`);
        assert.equal(applied.sha256, m.sha256);
        assert.equal(applied.registration.sequence, m.sequence);
        assert.deepEqual(applied.notices, []);
        return applied.registration;
      },
    );
  }
  await check(
    "CFG-P4-1 with no P4 key the scheduling model reads as today: selected, every P4 value null, Model S and the fit disabled, the existing values typed",
    () => {
      const read = modelPolicy(corr.R);
      assert.equal(read.outcome, "selected");
      for (const key of [
        "prep_s",
        "rec_s",
        "grid_min",
        "verification_s",
        "response_hours",
        "share_pct",
        "overnight_floor_s",
        "overnight_cap_s",
        "prep_options",
        "rec_options",
        "notice_options",
        "minimum_response_s",
        "horizon_days",
      ]) {
        assert.equal(read[key], null, key);
      }
      assert.equal(read.model_s_enabled, false);
      assert.equal(read.fit_enabled, false);
      assert.equal(read.pre_slot_s, PRE_SLOT_SECONDS);
      assert.equal(read.notice_s, 600);
      assert.equal(read.scheduled_ceiling_s, SCHEDULED_WINDOW_SECONDS);
      assert.equal(read.instant_window_s, INSTANT_WINDOW_SECONDS);
      assert.equal(read.scheduled_reservation_s, CORR_SCHEDULED_RESERVATION);
      assert.equal(read.instant_reservation_s, CORR_INSTANT_RESERVATION);
      assert.equal(read.grace_s, 0);
      assert.equal(read.join_window_s, 600);
      return read;
    },
  );
  await check(
    "CFG-P4-2 every P4 key set: each read typed (option sets ordered), Model S and the fit enabled",
    () => {
      corr.P4F = corrJurisdiction("SYN_P4_FULL", P4_FULL);
      const read = modelPolicy(corr.P4F);
      assert.equal(read.outcome, "selected");
      assert.equal(read.prep_s, 300);
      assert.equal(read.rec_s, 600);
      assert.equal(read.grid_min, 15);
      assert.equal(read.verification_s, 600);
      assert.deepEqual(read.response_hours, P4_FULL.scheduled_response_hours);
      assert.equal(read.share_pct, 50);
      assert.equal(read.overnight_floor_s, 43200);
      assert.equal(read.overnight_cap_s, 3600);
      assert.deepEqual(read.prep_options, [0, 300, 600]);
      assert.deepEqual(read.rec_options, [300, 600]);
      assert.deepEqual(read.notice_options, [2700, 3600]);
      assert.equal(read.minimum_response_s, 600);
      assert.equal(read.model_s_enabled, true);
      assert.equal(read.fit_enabled, true);
      return { model_s_enabled: true, fit_enabled: true };
    },
  );
  await check(
    "CFG-P4-3 a present malformed key, a partial Model S group, or Model S without the minimum response time reads policy_incomplete (never as unset); a buffer alone enables the fit only",
    () => {
      const outcomes = {};
      for (const [code, extra] of [
        ["SYN_P4_GRID", { start_grid_minutes: 20 }],
        ["SYN_P4_PREP", { preparation_buffer_seconds: "300" }],
        ["SYN_P4_HOURS", { scheduled_response_hours: { mon: [], xyz: [] } }],
        [
          "SYN_P4_PART",
          {
            ...P4_FULL,
            model_s_overnight_floor_seconds: undefined,
          },
        ],
        [
          "SYN_P4_NOMIN",
          { ...P4_FULL, scheduled_minimum_response_seconds: undefined },
        ],
        [
          "SYN_P4_OPTS",
          { attorney_recovery_buffer_options_seconds: [300, 300] },
        ],
      ]) {
        const read = modelPolicy(
          corrJurisdiction(code, JSON.parse(JSON.stringify(extra))),
        );
        outcomes[code] = read.outcome;
        assert.equal(read.outcome, "policy_incomplete", code);
        assert.equal(read.model_s_enabled, false, code);
        assert.equal(read.fit_enabled, false, code);
      }
      const buffer = modelPolicy(
        corrJurisdiction("SYN_P4_BUF", { recovery_buffer_seconds: 600 }),
      );
      assert.equal(buffer.outcome, "selected");
      assert.equal(buffer.fit_enabled, true);
      assert.equal(buffer.model_s_enabled, false);
      return outcomes;
    },
  );
  await check(
    "CFG-P4-4 the reminder offsets: none without a notification version, largest first when set, none when malformed; neither reader nor validator is executable by a request role",
    () => {
      const offsets = (value) =>
        B(
          `begin;
           ${value === undefined ? "" : `insert into public.policy_versions (id, policy_type_code, jurisdiction_id, regulatory_mode_id, version_label, parameters, status, effective_from, development_only) values ('${uid()}', 'notification', null, null, 'synthetic-p4-notification', ${lit({ critical_notification_types: [], acknowledgement_required_types: [], consultation_reminder_offsets_seconds: value })}::jsonb, 'draft', now() - interval '1 hour', true);`}
           select public.notification_reminder_offsets(now())::text;
           rollback;`,
        )
          .split("\n")
          .filter((line) => line.startsWith("{"))[0];
      assert.equal(offsets(undefined), "{}");
      assert.equal(offsets([900, 86400]), "{86400,900}");
      assert.equal(offsets([900, 900]), "{}");
      assert.equal(offsets([30]), "{}");
      for (const fn of [
        "scheduling_model_policy(uuid, timestamptz)",
        "notification_reminder_offsets(timestamptz)",
        "policy_whole_number_set_valid(jsonb, numeric, numeric, integer)",
        "scheduling_response_hours_valid(jsonb)",
      ]) {
        for (const role of ["anon", "authenticated", "service_role"]) {
          assert.equal(
            B(
              `select has_function_privilege('${role}', 'public.${fn}', 'execute');`,
            ),
            "f",
            `${role} ${fn}`,
          );
        }
      }
      return { set: offsets([900, 86400]) };
    },
  );
  await check(
    "CFG-P4-5 approval: every P4 key is validated; the kept time longer than the notice and a partial Model S group are refused; a full version is approvable",
    () => {
      const approvable = (parameters) =>
        B(
          `select public.policy_parameters_approvable('scheduling', '${corr.R}', ${lit(parameters)}::jsonb);`,
        );
      const base = { ...CORR_SCHEDULING, ...P4_FULL };
      assert.equal(approvable(base), "t");
      assert.equal(approvable(CORR_SCHEDULING), "t");
      for (const [key, bad] of [
        ["start_grid_minutes", 45],
        ["start_grid_minutes", "x"],
        ["preparation_buffer_seconds", 3601],
        ["capture_verification_seconds", 30],
        ["scheduled_response_hours", { mon: [["09:00", "08:00"]] }],
        ["model_s_target_share_percent", 101],
        ["attorney_minimum_notice_options_seconds", []],
        ["hold_pre_slot_interval_seconds", 601],
        ["hold_pre_slot_interval_seconds", "x"],
      ]) {
        assert.equal(approvable({ ...base, [key]: bad }), "f", key);
      }
      const partial = { ...base };
      delete partial.model_s_target_share_percent;
      assert.equal(approvable(partial), "f");
      const noMinimum = { ...base };
      delete noMinimum.scheduled_minimum_response_seconds;
      assert.equal(approvable(noMinimum), "f");
      assert.equal(
        B(
          `select public.policy_parameters_approvable('notification', null, ${lit({ critical_notification_types: ["request_accepted"], acknowledgement_required_types: ["consultation_ready"], consultation_reminder_offsets_seconds: [86400, 900] })}::jsonb);`,
        ),
        "t",
      );
      return { refused: 11 };
    },
  );
}

// The P4 relations: row level security on, no policy, no API privilege.
const P4_RELATIONS = Object.freeze([
  "attorney_scheduling_settings",
  "attorney_response_hours",
  "client_time_zones",
  "notification_preferences",
]);

const settingsOf = (attorney) =>
  asCorrAttorney(
    attorney,
    "select coalesce(row_to_json(s)::text, '<no row>') from public.attorney_scheduling_settings() as s;",
  );

async function p4SettingsChecks() {
  await check(
    "SET-P4-1 the four P4 relations have row level security on, no policy, and no API role holds any privilege on them",
    () => {
      for (const relation of P4_RELATIONS) {
        assert.equal(
          B(
            `select relrowsecurity::text || ':' || (select count(*) from pg_policies where schemaname = 'public' and tablename = '${relation}') from pg_class where oid = 'public.${relation}'::regclass;`,
          ),
          "true:0",
          relation,
        );
        for (const role of ["anon", "authenticated", "service_role"]) {
          for (const privilege of ["select", "insert", "update", "delete"]) {
            assert.equal(
              B(
                `select has_table_privilege('${role}', 'public.${relation}', '${privilege}');`,
              ),
              "f",
              `${role} ${privilege} ${relation}`,
            );
          }
        }
      }
      for (const fn of [
        "attorney_effective_zone(uuid)",
        "client_effective_zone(uuid)",
        "attorney_response_hours_json(uuid)",
        "scheduling_attorney_policy(uuid, uuid, timestamptz)",
        "notification_email_wanted(uuid, text)",
      ]) {
        for (const role of ["anon", "authenticated", "service_role"]) {
          assert.equal(
            B(
              `select has_function_privilege('${role}', 'public.${fn}', 'execute');`,
            ),
            "f",
            `${role} ${fn}`,
          );
        }
      }
      for (const fn of [
        "attorney_set_scheduling_settings(integer, integer, integer)",
        "attorney_confirm_response_hours(jsonb)",
        "attorney_scheduling_settings()",
        "attorney_scheduling_policy()",
        "client_set_time_zone(text, boolean)",
        "client_time_zone()",
        "notification_set_preference(text, boolean)",
        "notification_preferences()",
        "client_counterpart_time_zone(uuid, uuid)",
        "attorney_counterpart_time_zone(uuid)",
      ]) {
        assert.equal(
          B(
            `select has_function_privilege('anon', 'public.${fn}', 'execute')::text || has_function_privilege('authenticated', 'public.${fn}', 'execute')::text || (select prosecdef::text || array_to_string(proconfig, ',') from pg_proc where oid = 'public.${fn}'::regprocedure);`,
          ),
          fn.startsWith("attorney_set") ||
            fn.startsWith("attorney_confirm") ||
            fn.startsWith("client_set") ||
            fn.startsWith("notification_set")
            ? "falsetruetruesearch_path=pg_catalog, pg_temp,lock_timeout=3s"
            : "falsetruetruesearch_path=pg_catalog, pg_temp",
          fn,
        );
      }
      return { relations: P4_RELATIONS };
    },
  );
  await check(
    "SET-P4-2 the attorney's own settings: a choice outside a licensed jurisdiction's options is not_offered, an offered one applies (audited) and is effective only while the policy offers it, null returns to the policy value; a client, anon and another attorney cannot set or read them",
    () => {
      const attorney = corrAttorney("Synthetic P4 Settings", [corr.P4F]);
      corr.settingsAttorney = attorney;
      const set = (prep, rec, notice) =>
        asCorrAttorney(
          attorney,
          `select public.attorney_set_scheduling_settings(${prep}, ${rec}, ${notice});`,
        );
      assert.equal(
        settingsOf(attorney),
        `{"preparation_buffer_seconds":null,"recovery_buffer_seconds":null,"minimum_notice_seconds":null,"response_hours_confirmed_at":null,"response_hours":{},"timezone_name":${JSON.stringify(AVAILABILITY_ZONE)}}`,
      );
      assert.equal(set(120, "null", "null"), "not_offered");
      assert.equal(set("null", 900, "null"), "not_offered");
      assert.equal(set("null", "null", 7200), "not_offered");
      assert.equal(set(4000, "null", "null"), "invalid");
      assert.equal(set("null", "null", "null"), "unchanged");
      assert.equal(set(0, 300, 3600), "applied");
      assert.equal(set(0, 300, 3600), "unchanged");
      const effective = JSON.parse(
        B(
          `select row_to_json(a)::text from public.scheduling_attorney_policy('${attorney.profile}', '${corr.P4F}', now()) as a;`,
        ),
      );
      assert.equal(effective.prep_s, 0);
      assert.equal(effective.rec_s, 300);
      assert.equal(effective.notice_s, 3600);
      assert.equal(effective.policy_prep_s, 300);
      assert.equal(effective.policy_rec_s, 600);
      assert.equal(effective.fit_enabled, true);
      // Another jurisdiction (no option set) uses its own policy values.
      const other = JSON.parse(
        B(
          `select row_to_json(a)::text from public.scheduling_attorney_policy('${attorney.profile}', '${corr.R}', now()) as a;`,
        ),
      );
      assert.equal(other.prep_s, null);
      assert.equal(other.rec_s, null);
      assert.equal(other.notice_s, 600);
      assert.equal(other.fit_enabled, false);
      const audits = B(
        `select count(*) || ':' || string_agg(after_snapshot::text, ',') from public.audit_events where action_code = 'attorney_scheduling_settings.set' and resource_id = '${attorney.profile}';`,
      );
      assert.equal(
        audits,
        `1:{"minimum_notice_seconds": 3600, "recovery_buffer_seconds": 300, "preparation_buffer_seconds": 0}`,
      );
      assert.equal(set("null", "null", "null"), "applied");
      const client = bookingClient();
      assert.equal(
        asCorrClient(
          client,
          "select public.attorney_set_scheduling_settings(0, 300, 3600);",
        ),
        "denied",
      );
      assert.equal(
        asCorrClient(
          client,
          "select count(*) from public.attorney_scheduling_settings();",
        ),
        "0",
      );
      assert.equal(
        as(
          "anon",
          null,
          "select public.attorney_set_scheduling_settings(0, 300, 3600);",
          { db: BOOKING_DB },
        ),
        "ERROR 42501",
      );
      return {
        effective: [effective.prep_s, effective.rec_s, effective.notice_s],
      };
    },
  );
  await check(
    "SET-P4-3 response hours: confirmed atomically in the policy shape (audited), an empty confirmation is explicitly empty, a malformed one is refused and changes nothing; receiving follows the confirmation and a span",
    () => {
      const attorney = corr.settingsAttorney;
      const confirm = (spans) =>
        asCorrAttorney(
          attorney,
          `select public.attorney_confirm_response_hours(${lit(spans)}::jsonb);`,
        );
      const policy = () =>
        JSON.parse(
          B(
            `select row_to_json(a)::text from public.scheduling_attorney_policy('${attorney.profile}', '${corr.P4F}', now()) as a;`,
          ),
        );
      assert.equal(policy().hours_confirmed, false);
      assert.equal(policy().receiving, false);
      const week = {
        mon: [
          ["08:00", "12:00"],
          ["13:00", "24:00"],
        ],
        fri: [["09:30", "17:45"]],
      };
      assert.equal(confirm(week), "applied");
      assert.deepEqual(JSON.parse(settingsOf(attorney)).response_hours, week);
      assert.equal(policy().receiving, true);
      assert.deepEqual(policy().attorney_hours, week);
      assert.equal(confirm({ mon: [["12:00", "08:00"]] }), "invalid");
      assert.deepEqual(JSON.parse(settingsOf(attorney)).response_hours, week);
      assert.equal(confirm({}), "applied");
      assert.deepEqual(JSON.parse(settingsOf(attorney)).response_hours, {});
      assert.equal(policy().hours_confirmed, true);
      assert.equal(policy().receiving, false);
      assert.equal(
        B(
          `select count(*) from public.audit_events where action_code = 'attorney_response_hours.confirmed' and resource_id = '${attorney.profile}';`,
        ),
        "2",
      );
      assert.equal(confirm(week), "applied");
      return { confirmed: true };
    },
  );
  await check(
    "SET-P4-4 the client's time zone: the browser's zone is saved once (only if unset), the client may change it (audited), an unknown zone is invalid, an attorney without a client profile is denied; the attorney sees an offered Request's client zone and the client their attorney's",
    () => {
      const client = bookingClient(booking.area);
      const setZone = (zone, onlyIfUnset) =>
        asCorrClient(
          client,
          `select public.client_set_time_zone(${lit(zone)}, ${onlyIfUnset});`,
        );
      const zone = () =>
        asCorrClient(
          client,
          "select coalesce((select coalesce(timezone_name, '<none>') from public.client_time_zone()), '<no row>');",
        );
      assert.equal(zone(), "<none>");
      assert.equal(setZone("Mars/Olympus", true), "invalid");
      assert.equal(setZone("America/Denver", true), "applied");
      assert.equal(setZone("America/Chicago", true), "unchanged");
      assert.equal(zone(), "America/Denver");
      assert.equal(setZone("America/Chicago", false), "applied");
      assert.equal(setZone("America/Chicago", false), "unchanged");
      assert.equal(
        B(
          `select count(*) from public.audit_events where action_code = 'client_time_zone.set' and resource_id = '${client.client}';`,
        ),
        "2",
      );
      assert.equal(
        asCorrAttorney(
          corr.settingsAttorney,
          "select public.client_set_time_zone('America/Denver', false);",
        ),
        "denied",
      );
      const attorney = corrAttorney("Synthetic P4 Zone", [corr.R]);
      B(
        `insert into public.attorney_time_zones (attorney_id, timezone_name) values ('${attorney.profile}', 'America/Phoenix');`,
      );
      const r = corrRequest(attorney, corr.R, "scheduled", {
        client,
        slot: corrSlot(600),
      });
      corrAuthorize(r);
      assert.equal(
        asCorrClient(
          client,
          `select timezone_name from public.client_counterpart_time_zone('${r.id}', null);`,
        ),
        "America/Phoenix",
      );
      assert.equal(
        asCorrClient(
          client,
          `select count(*) from public.client_counterpart_time_zone('${r.id}', '${uid()}');`,
        ),
        "0",
      );
      const stranger = bookingClient();
      assert.equal(
        asCorrClient(
          stranger,
          `select count(*) from public.client_counterpart_time_zone('${r.id}', null);`,
        ),
        "0",
      );
      assert.equal(
        asCorrAttorney(
          attorney,
          `select timezone_name from public.attorney_counterpart_time_zone('${r.id}');`,
        ),
        "America/Chicago",
      );
      assert.equal(
        asCorrAttorney(
          corr.settingsAttorney,
          `select count(*) from public.attorney_counterpart_time_zone('${r.id}');`,
        ),
        "0",
      );
      return { client: zone() };
    },
  );
  await check(
    "SET-P4-5 notification preferences: enabled with no row, the person may turn reminders and the attorney's email switch off and on (audited), an unknown code is invalid; only a reminder email (either switch) or a new request email (the attorney's switch) the person turned off is unwanted, a type the notification policy marks critical is always wanted, every other type always wanted",
    () => {
      const client = bookingClient();
      const prefs = () =>
        asCorrClient(
          client,
          "select string_agg(preference_code || '=' || enabled, ',') from public.notification_preferences();",
        );
      const setPref = (code, enabled) =>
        asCorrClient(
          client,
          `select public.notification_set_preference(${lit(code)}, ${enabled});`,
        );
      const wanted = (type) =>
        B(
          `select public.notification_email_wanted('${client.user}', ${lit(type)});`,
        );
      assert.equal(prefs(), "consultation_reminders=true,attorney_email=true");
      assert.equal(wanted("consultation_reminder"), "t");
      assert.equal(wanted("request_awaiting_decision"), "t");
      assert.equal(setPref("marketing", false), "invalid");
      assert.equal(setPref("consultation_reminders", true), "unchanged");
      assert.equal(setPref("consultation_reminders", false), "applied");
      assert.equal(prefs(), "consultation_reminders=false,attorney_email=true");
      assert.equal(wanted("consultation_reminder"), "f");
      assert.equal(wanted("request_awaiting_decision"), "t");
      for (const type of [
        "request_accepted",
        "payment_failed",
        "consultation_cancelled",
        "request_received",
      ]) {
        assert.equal(wanted(type), "t", type);
      }
      assert.equal(setPref("consultation_reminders", true), "applied");
      assert.equal(wanted("consultation_reminder"), "t");
      // P4 completion (addendum 6): the attorney's email switch, "New
      // requests and consultation reminders".
      assert.equal(setPref("attorney_email", false), "applied");
      assert.equal(prefs(), "consultation_reminders=true,attorney_email=false");
      assert.equal(wanted("consultation_reminder"), "f");
      assert.equal(wanted("request_awaiting_decision"), "f");
      for (const type of ["request_accepted", "consultation_cancelled"]) {
        assert.equal(wanted(type), "t", type);
      }
      // Preferences govern optional types only: a type the notification
      // policy marks critical is always wanted.
      const critical = B(
        "select coalesce(array_to_string(t.critical_types, ','), '') from public.notification_configured_types(clock_timestamp()) as t;",
      )
        .split(",")
        .filter(Boolean);
      for (const type of critical) {
        assert.equal(wanted(type), "t", `critical ${type}`);
      }
      assert.equal(setPref("attorney_email", true), "applied");
      assert.equal(wanted("request_awaiting_decision"), "t");
      assert.equal(
        B(
          `select count(*) from public.audit_events where action_code = 'notification_preference.set' and resource_id = '${client.user}';`,
        ),
        "4",
      );
      assert.equal(
        as(
          "anon",
          null,
          "select public.notification_set_preference('consultation_reminders', false);",
          { db: BOOKING_DB },
        ),
        "ERROR 42501",
      );
      return { preferences: prefs() };
    },
  );
}

// ---------------------------------------------------------------------------
// P4 step 3 (20261221030000): protected intervals, buffers and the grid.
// ---------------------------------------------------------------------------

// Epoch milliseconds of a list of [start, end] pairs as JSON text.
const pairsOf = (text) =>
  JSON.parse(text ?? "[]").map(([a, b]) => [Date.parse(a), Date.parse(b)]);

// Two answers that differ only by the microseconds between two readings of
// the clock (a window starting at now plus the notice).
function assertSamePairs(legacy, current, label) {
  assert.equal(current.length, legacy.length, `${label}: count`);
  legacy.forEach(([a, b], index) => {
    const [c, d] = current[index];
    assert.ok(
      Math.abs(a - c) < 2000 && Math.abs(b - d) < 2000,
      `${label} #${index}`,
    );
  });
}

const startsOf = (schema, attorney, jurisdiction, minutes) =>
  pairsOf(
    B(
      `select coalesce(json_agg(json_build_array(s.slot_start, s.slot_end) order by s.slot_start), '[]')::text from ${schema}.booking_slot_starts('${attorney}', '${jurisdiction}', ${minutes}, '-infinity', 'infinity', 1000) as s;`,
    ),
  );

const windowsOf = (schema, attorney, jurisdiction) =>
  pairsOf(
    B(
      `select coalesce(json_agg(json_build_array(w.window_start, w.window_end) order by w.window_start), '[]')::text from ${schema}.scheduling_offered_windows('${attorney}', '${jurisdiction}', 1000) as w;`,
    ),
  );

const slotProblem = (schema, attorney, start, minutes, jurisdiction) =>
  B(
    `select coalesce(${schema}.scheduling_slot_problem('${attorney}', ${lit(start)}::timestamptz, ${lit(start)}::timestamptz + interval '${minutes} minutes', '${jurisdiction}'), 'ok');`,
  );

const protectedOf = (attorney) =>
  JSON.parse(
    B(
      `select coalesce(json_agg(json_build_object('kind', i.kind, 'starts_at', i.starts_at, 'ends_at', i.ends_at, 'from', i.protected_from, 'to', i.protected_to, 'source', i.source_id) order by i.protected_from), '[]')::text from public.scheduling_protected_intervals('${attorney}', now() - interval '1 day', now() + interval '60 days', null) as i;`,
    ),
  );

// A start at least the given minutes from now, on a whole minute, at least
// two hours from a midnight both in UTC (a probe may add a date's own rule
// in UTC) and in AVAILABILITY_ZONE (the synthetic attorneys' hours are one
// window per local day, and a buffered slot is contained in one window).
// It only moves a start later, by whole quarter hours past the first clear
// minute.
const dayInSlot = (minutes) => {
  const clear = (instant, offset) => {
    const minute =
      ((((instant + offset) % 86400000) + 86400000) % 86400000) / 60000;
    return minute >= 120 && minute < 1320;
  };
  let at = Date.parse(corrSlot(minutes));
  while (!(clear(at, 0) && clear(at, AVAILABILITY_OFFSET_MS))) {
    at = Math.floor(at / 900000) * 900000 + 900000;
  }
  return new Date(at).toISOString();
};

// A start at least the given minutes from now, on a whole quarter hour.
const quarterSlot = (minutes) =>
  new Date(
    Math.ceil((Date.now() + minutes * 60000) / 900000) * 900000,
  ).toISOString();

async function p4GridChecks() {
  await check(
    "GRID-P4-1 with no buffer and no grid configured, every slot answer, held-slot answer, offered window, start list and the Review's starts equal the pre-P4 definitions; the calendar equals the pre-P4 calendar (P4 completion: no Talk Now block while the fit is off, although a Talk Now is accepted)",
    () => {
      // The overrun is set so that a Talk Now has a window (it is never busy
      // time); no P4 key is set.
      const j = corrJurisdiction("SYN_P4_LEGACY", {
        consultation_overrun_seconds: CORR_GRACE,
      });
      const attorney = corrAttorney("Synthetic P4 Legacy", [j]);
      // Starts that never cross a local midnight (the synthetic rules are
      // daily windows), the Hold at least three hours after the Booking.
      const bookedSlot = dayInSlot(150);
      const booked = corrBooking(attorney, j, bookedSlot);
      const heldSlot = dayInSlot(
        (Date.parse(bookedSlot) - Date.now()) / 60000 + 180,
      );
      const held = corrRequest(attorney, j, "scheduled", { slot: heldSlot });
      const blackout = plus(heldSlot, 180);
      B(
        `insert into public.blackouts (attorney_id, starts_at, ends_at, reason_code) values ('${attorney.profile}', ${lit(blackout)}, ${lit(plus(blackout, 45))}, 'synthetic');`,
      );
      let compared = 0;
      for (let minute = 13; minute < 1080; minute += 7) {
        const start = corrSlot(minute);
        for (const length of [30, 60]) {
          assert.equal(
            slotProblem("public", attorney.profile, start, length, j),
            slotProblem("legacy", attorney.profile, start, length, j),
            `${start} ${length}`,
          );
          compared += 1;
        }
      }
      const hold = `(select h from public.slot_holds as h where h.consultation_request_id = '${held.id}')`;
      assert.equal(
        B(
          `select coalesce(public.decision_slot_problem(${hold}, '${j}'), 'ok') || '|' || coalesce(legacy.decision_slot_problem(${hold}, '${j}'), 'ok');`,
        ),
        "ok|ok",
      );
      assertSamePairs(
        windowsOf("legacy", attorney.profile, j),
        windowsOf("public", attorney.profile, j),
        "windows",
      );
      for (const length of [30, 60]) {
        const legacy = startsOf("legacy", attorney.profile, j, length);
        assert.ok(legacy.length > 100, `starts ${length}`);
        assertSamePairs(
          legacy,
          startsOf("public", attorney.profile, j, length),
          `starts ${length}`,
        );
      }
      const client = bookingClient(booking.area);
      const referral = corrReferral(client, attorney, j, "scheduled");
      const review = (schema) =>
        pairsOf(
          asCorrClient(
            client,
            `select coalesce(json_agg(json_build_array(s.slot_start, s.slot_end) order by s.slot_start), '[]')::text from ${schema}.request_slot_starts(${lit(referral)}, 'synthetic_video', 30) as s;`,
          ),
        );
      const legacyReview = review("legacy");
      assert.equal(legacyReview.length, 20);
      assertSamePairs(legacyReview, review("public"), "review");
      // A Talk Now accepted now (its window is open while the calendar is read).
      const talk = corrTalkNow(attorney, j);
      const calendar = (schema) =>
        JSON.parse(
          asCorrAttorney(
            attorney,
            `select coalesce(json_agg(json_build_array(c.entry_kind, c.entry_id, c.starts_at, c.ends_at, c.entry_state) order by c.starts_at, c.entry_kind, c.entry_id), '[]')::text from ${schema}.attorney_schedule_calendar(current_date, 7) as c;`,
          ),
        );
      const legacyCalendar = calendar("legacy");
      const currentCalendar = calendar("public");
      // DEV-001 release 6 staging fixes (P4 completion): the Talk Now block
      // follows the configuration; with every P4 key unset the calendar is
      // the pre-P4 calendar, byte for byte.
      assert.ok(talk.consultation);
      assert.deepEqual(currentCalendar, legacyCalendar);
      assert.deepEqual(
        currentCalendar
          .filter(([kind]) => kind !== "window" && kind !== "blackout")
          .map(([kind, id]) => `${kind}:${id}`)
          .sort(),
        [
          `booking:${B(`select id from public.bookings where consultation_id = '${booked.consultation}';`)}`,
          `hold:${B(`select id from public.slot_holds where consultation_request_id = '${held.id}';`)}`,
        ].sort(),
      );
      // Every protected interval is its bare interval; no recovery row.
      for (const row of protectedOf(attorney.profile)) {
        assert.equal(row.from, row.starts_at, row.kind);
        assert.equal(row.to, row.ends_at, row.kind);
        assert.notEqual(row.kind, "recovery");
      }
      corr.legacyAttorney = attorney;
      return {
        slotAnswersCompared: compared,
        reviewStarts: legacyReview.length,
      };
    },
  );
  await check(
    "GRID-P4-2 preparation and recovery protect each commitment with its own jurisdiction's buffers: a slot whose buffered time meets a Booking, a Hold or a Talk Now is refused, touching is allowed, every listed start passes the slot check, and a Blackout over a held slot's preparation now refuses the acceptance",
    () => {
      const j = corrJurisdiction("SYN_P4_BUFFER", {
        preparation_buffer_seconds: 300,
        recovery_buffer_seconds: 600,
      });
      const attorney = corrAttorney("Synthetic P4 Buffers", [j]);
      const slot = dayInSlot(240);
      const booked = corrBooking(attorney, j, slot);
      const bookingId = B(
        `select id from public.bookings where consultation_id = '${booked.consultation}';`,
      );
      const row = protectedOf(attorney.profile).find(
        (r) => r.source === bookingId,
      );
      assert.equal(Date.parse(row.from), Date.parse(slot) - 300000);
      assert.equal(Date.parse(row.to), Date.parse(plus(slot, 30)) + 600000);
      // Before: the candidate's own recovery (600 s) and the Booking's
      // preparation (300 s) keep 15.5 minutes clear.
      assert.equal(
        slotProblem("public", attorney.profile, plus(slot, -45), 30, j),
        "ok",
      );
      assert.equal(
        slotProblem("public", attorney.profile, plus(slot, -44), 30, j),
        "booking_conflict",
      );
      assert.equal(
        slotProblem("legacy", attorney.profile, plus(slot, -44), 30, j),
        "ok",
      );
      // After: the Booking's recovery (600 s) and the candidate's
      // preparation (300 s).
      assert.equal(
        slotProblem("public", attorney.profile, plus(slot, 45), 30, j),
        "ok",
      );
      assert.equal(
        slotProblem("public", attorney.profile, plus(slot, 44), 30, j),
        "booking_conflict",
      );
      // Every listed start passes the slot check, and none meets the
      // Booking's protected time with its own buffers.
      const starts = startsOf("public", attorney.profile, j, 30);
      assert.ok(starts.length > 50);
      for (const [start] of starts.slice(0, 120)) {
        assert.equal(
          slotProblem(
            "public",
            attorney.profile,
            new Date(start).toISOString(),
            30,
            j,
          ),
          "ok",
          new Date(start).toISOString(),
        );
        assert.ok(
          start + 30 * 60000 + 600000 <= Date.parse(row.from) ||
            start - 300000 >= Date.parse(row.to),
        );
      }
      // A Talk Now's recovery is protected too.
      const talkJurisdiction = corrJurisdiction("SYN_P4_TALK_BUFFER", {
        preparation_buffer_seconds: 300,
        recovery_buffer_seconds: 600,
        consultation_overrun_seconds: 300,
      });
      const talkAttorney = corrAttorney("Synthetic P4 Talk Buffer", [
        talkJurisdiction,
      ]);
      const talk = corrTalkNow(talkAttorney, talkJurisdiction);
      const consultation = protectedOf(talkAttorney.profile).find(
        (r) => r.kind === "consultation",
      );
      assert.equal(consultation.source, talk.consultation);
      assert.equal(
        Date.parse(consultation.to),
        Date.parse(consultation.ends_at) + 600000,
      );
      // DEV-001 release 6 staging fixes (P4 completion): with the fit on (a
      // buffer configured) and Talk Now set up for the platform, the
      // attorney's calendar shows the Talk Now block and its recovery; with
      // the platform's bookability unselected, no block (the recovery stays:
      // it is the jurisdiction's buffer).
      const talkCalendar = () =>
        asCorrAttorney(
          talkAttorney,
          `select coalesce(string_agg(c.entry_kind, ',' order by c.starts_at, c.entry_kind), '') from public.attorney_schedule_calendar(current_date, 2) as c where c.entry_id = '${talk.consultation}';`,
        );
      assert.equal(talkCalendar(), "consultation,recovery");
      const bookability = B(
        "select coalesce(json_agg(json_build_array(v.id, v.effective_from)), '[]')::text from public.policy_versions as v where v.policy_type_code = 'bookability' and v.effective_from <= clock_timestamp() and (v.effective_until is null or v.effective_until > clock_timestamp());",
      );
      const versions = JSON.parse(bookability);
      assert.ok(versions.length > 0);
      const moveBookability = (to) =>
        B(
          `alter table public.policy_versions disable trigger user; ${versions
            .map(
              ([id, from]) =>
                `update public.policy_versions set effective_from = ${to === null ? lit(from) : to} where id = '${id}';`,
            )
            .join(
              " ",
            )} alter table public.policy_versions enable trigger user;`,
        );
      moveBookability("clock_timestamp() + interval '100 years'");
      try {
        assert.equal(
          B(
            "select coalesce(string_agg(p.outcome, ','), '') from public.scheduling_policy('bookability', null, clock_timestamp()) as p;",
          ) === "selected",
          false,
        );
        assert.equal(talkCalendar(), "recovery");
      } finally {
        moveBookability(null);
      }
      assert.equal(talkCalendar(), "consultation,recovery");
      // The held slot: a Blackout over its preparation only.
      const heldSlot = dayInSlot(600);
      const held = corrRequest(attorney, j, "scheduled", { slot: heldSlot });
      B(
        `insert into public.blackouts (attorney_id, starts_at, ends_at, reason_code) values ('${attorney.profile}', ${lit(plus(heldSlot, -4))}, ${lit(heldSlot)}, 'synthetic');`,
      );
      const hold = `(select h from public.slot_holds as h where h.consultation_request_id = '${held.id}')`;
      assert.equal(
        B(
          `select coalesce(public.decision_slot_problem(${hold}, '${j}'), 'ok') || '|' || coalesce(legacy.decision_slot_problem(${hold}, '${j}'), 'ok');`,
        ),
        "blackout|ok",
      );
      // The attorney's calendar shows the preparation and the recovery.
      const entries = JSON.parse(
        asCorrAttorney(
          attorney,
          `select coalesce(json_agg(json_build_array(c.entry_kind, c.entry_id, c.starts_at, c.ends_at) order by c.starts_at), '[]')::text from public.attorney_schedule_calendar(current_date, 7) as c where c.entry_id = '${bookingId}';`,
        ),
      ).map(([kind, , a, b]) => [kind, Date.parse(a), Date.parse(b)]);
      assert.deepEqual(entries, [
        ["preparation", Date.parse(slot) - 300000, Date.parse(slot)],
        ["booking", Date.parse(slot), Date.parse(plus(slot, 30))],
        [
          "recovery",
          Date.parse(plus(slot, 30)),
          Date.parse(plus(slot, 30)) + 600000,
        ],
      ]);
      return { starts: starts.length };
    },
  );
  await check(
    "GRID-P4-3 the start grid: a start off the attorney's local grid is not_on_grid, the starts are every grid step on the attorney's clock (an offset zone included), the second occurrence of a repeated local time is never on the grid, and without a zone nothing is",
    () => {
      const j = corrJurisdiction("SYN_P4_QUARTER", { start_grid_minutes: 15 });
      const attorney = corrAttorney("Synthetic P4 Grid", [j]);
      const on = quarterSlot(180);
      assert.equal(slotProblem("public", attorney.profile, on, 30, j), "ok");
      assert.equal(
        slotProblem("public", attorney.profile, plus(on, 7), 30, j),
        "not_on_grid",
      );
      const starts = startsOf("public", attorney.profile, j, 30);
      assert.ok(starts.length > 100);
      assert.ok(starts.every(([start]) => start % 900000 === 0));
      assert.ok(starts.some(([start]) => start % 1800000 !== 0));
      // An hourly grid on a clock half an hour off UTC.
      const hourly = corrJurisdiction("SYN_P4_HOURLY", {
        start_grid_minutes: 60,
      });
      const offset = corrAttorney("Synthetic P4 Offset", [hourly]);
      B(
        `insert into public.attorney_time_zones (attorney_id, timezone_name, updated_at) values ('${offset.profile}', 'Asia/Kolkata', now());`,
      );
      const offsetStarts = startsOf("public", offset.profile, hourly, 30);
      assert.ok(offsetStarts.length > 50);
      assert.ok(
        offsetStarts.every(([start]) => new Date(start).getUTCMinutes() === 30),
      );
      assert.equal(
        B(
          `select public.scheduling_start_on_grid('2026-11-01 05:30:00+00', 30, 'America/New_York')::text || public.scheduling_start_on_grid('2026-11-01 06:30:00+00', 30, 'America/New_York')::text || public.scheduling_start_on_grid('2026-11-01 06:30:00+00', 30, null)::text || public.scheduling_start_on_grid('2026-11-01 06:31:00+00', null, null)::text;`,
        ),
        "truefalsefalsetrue",
      );
      return { starts: starts.length, offsetStarts: offsetStarts.length };
    },
  );
  await check(
    "GRID-P4-4 an attorney's own preparation applies to their commitments while the policy offers it, and a malformed P4 key fails closed (policy_unavailable; no window, start or Review start)",
    () => {
      const j = corrJurisdiction("SYN_P4_CHOICE", {
        preparation_buffer_seconds: 300,
        attorney_preparation_buffer_options_seconds: [0, 300, 600],
      });
      const narrow = corrJurisdiction("SYN_P4_NARROW", {
        preparation_buffer_seconds: 300,
        attorney_preparation_buffer_options_seconds: [0, 300],
      });
      const attorney = corrAttorney("Synthetic P4 Choice", [j, narrow]);
      B(
        `insert into public.attorney_scheduling_settings (attorney_id, preparation_buffer_seconds, updated_at) values ('${attorney.profile}', 600, now());`,
      );
      const slot = dayInSlot(240);
      const booked = corrBooking(attorney, j, slot);
      const bookingId = B(
        `select id from public.bookings where consultation_id = '${booked.consultation}';`,
      );
      const row = protectedOf(attorney.profile).find(
        (r) => r.source === bookingId,
      );
      assert.equal(Date.parse(row.from), Date.parse(slot) - 600000);
      assert.equal(row.to, row.ends_at);
      // Where the policy does not offer it, the policy value applies.
      // At least three hours after the first start, whatever the time of day
      // (dayInSlot only moves a start later).
      const narrowSlot = dayInSlot(
        (Date.parse(slot) - Date.now()) / 60000 + 180,
      );
      const narrowBooked = corrBooking(attorney, narrow, narrowSlot);
      const narrowId = B(
        `select id from public.bookings where consultation_id = '${narrowBooked.consultation}';`,
      );
      assert.equal(
        Date.parse(
          protectedOf(attorney.profile).find((r) => r.source === narrowId).from,
        ),
        Date.parse(narrowSlot) - 300000,
      );
      const bad = corrJurisdiction("SYN_P4_BAD_GRID", {
        start_grid_minutes: 20,
      });
      const badAttorney = corrAttorney("Synthetic P4 Bad Grid", [bad]);
      assert.equal(
        slotProblem("public", badAttorney.profile, quarterSlot(180), 30, bad),
        "policy_unavailable",
      );
      assert.equal(
        slotProblem("legacy", badAttorney.profile, quarterSlot(180), 30, bad),
        "ok",
      );
      assert.equal(windowsOf("public", badAttorney.profile, bad).length, 0);
      assert.equal(startsOf("public", badAttorney.profile, bad, 30).length, 0);
      return { attorneyPreparation: 600 };
    },
  );
}

// P4 step 4: the Talk Now fit and the derived state.
const talkStateOf = (attorney, jurisdiction) =>
  JSON.parse(
    B(
      `select json_build_object('state', t.state, 'until', t.until_at, 'next', t.next_protected_start, 'fitting', t.fitting_minutes)::text from public.talk_now_state('${attorney}', '${jurisdiction}') as t;`,
    ),
  );
const factorsOf = (request) =>
  JSON.parse(
    B(
      `select coalesce(json_agg(f order by e.evaluated_at, e.id, x.n), '[]')::text from public.bookability_evaluations as e cross join lateral jsonb_array_elements(e.constraint_results) with ordinality as x(f, n) where e.context_type = 'consultation_request' and e.context_id = '${request}';`,
    ),
  );
const lengthsOf = (attorney, jurisdiction) =>
  as(
    "anon",
    null,
    `select coalesce(json_agg(json_build_array(l.duration_minutes, l.fits_now, l.schedulable) order by l.duration_minutes), '[]')::text from public.public_attorney_talk_now_lengths('${attorney}', '${jurisdiction}') as l;`,
    { db: BOOKING_DB },
  );
const FIT_KEYS = Object.freeze({
  consultation_overrun_seconds: CORR_GRACE,
  recovery_buffer_seconds: 600,
  capture_verification_seconds: 600,
});
const INSTANT_STATUS_COLUMNS =
  "instant_on, intent_expires_at, session_active, session_expires_at, presence_configured, other_sessions_on";

async function p4FitChecks() {
  await check(
    "FIT-P4-1 with no buffer and no capture verification configured the fit never applies: Available Now, the Talk Now Request and its Bookability factors, the accepted Talk Now's window and the six existing columns of the attorney's Instant status are exactly as before, although a Booking starts in 40 minutes",
    () => {
      const j = corrJurisdiction("SYN_P4_FIT_OFF", {
        consultation_overrun_seconds: CORR_GRACE,
      });
      const attorney = corrAttorney("Synthetic P4 Fit Off", [j]);
      corrBooking(attorney, j, corrSlot(40));
      assert.equal(
        B(
          `select public.discovery_available_now('${attorney.profile}')::text || '|' || legacy.discovery_available_now('${attorney.profile}')::text;`,
        ),
        "true|true",
      );
      const status = (schema) =>
        asCorrAttorney(
          attorney,
          `select row(${INSTANT_STATUS_COLUMNS})::text from ${schema}.attorney_instant_status();`,
        );
      assert.equal(status("public"), status("legacy"));
      const talk = corrTalkNow(attorney, j);
      assert.ok(
        factorsOf(talk.id).every((f) => f.factor !== "instant_fit"),
        "no instant_fit factor",
      );
      const timing = (schema) =>
        B(
          `select row(t.outcome, t.opens_at, t.closes_at)::text from ${schema}.consultation_timing('${talk.consultation}', clock_timestamp()) as t;`,
        );
      assert.equal(timing("public"), timing("legacy"));
      return { state: talkStateOf(attorney.profile, j).state };
    },
  );
  await check(
    "FIT-P4-2 where recovery and the capture verification are configured, a Booking 40 minutes away leaves no time for a full Talk Now (reservation + response + verification + length + recovery): the state is no_fit until it, Available Now is false (legacy true), a Talk Now Request is refused not_available (no_length_fits), and the public lengths say not available now but schedulable",
    () => {
      const j = corrJurisdiction("SYN_P4_FIT_NEAR", FIT_KEYS);
      const attorney = corrAttorney("Synthetic P4 Fit Near", [j]);
      const slot = corrSlot(40);
      corrBooking(attorney, j, slot);
      const next = B(
        `select public.scheduling_next_protected_start('${attorney.profile}', clock_timestamp());`,
      );
      assert.equal(Date.parse(next), Date.parse(slot));
      assert.equal(
        B(
          `select public.scheduling_talk_now_fits('${attorney.profile}', '${j}', clock_timestamp(), 30, 'display')::text || '|' || public.scheduling_talk_now_fits('${attorney.profile}', '${j}', clock_timestamp(), 30, 'acceptance')::text;`,
        ),
        "false|false",
      );
      const listed =
        B(
          `select public.discovery_attorney_listed('${attorney.profile}', '${j}');`,
        ) === "t";
      assert.equal(listed, true, "the synthetic attorney is listed");
      const state = talkStateOf(attorney.profile, j);
      assert.equal(state.state, listed ? "no_fit" : "schedule_only");
      if (listed) {
        assert.equal(Date.parse(state.until), Date.parse(slot));
        assert.deepEqual(state.fitting, []);
        assert.deepEqual(JSON.parse(lengthsOf(attorney.profile, j)), [
          [30, false, true],
          [60, false, true],
        ]);
      }
      assert.equal(
        B(
          `select public.discovery_available_now('${attorney.profile}')::text || '|' || legacy.discovery_available_now('${attorney.profile}')::text;`,
        ),
        "false|true",
      );
      assert.equal(
        corrLine(bookingClient(booking.area), attorney, j, "instant"),
        "not_available||no_length_fits",
      );
      const status = asCorrAttorney(
        attorney,
        `select coalesce(talk_now_state, '') from public.attorney_instant_status();`,
      );
      assert.equal(status, listed ? "no_fit" : "schedule_only");
      return { listed, state: state.state };
    },
  );
  await check(
    "FIT-P4-3 with the next Booking far enough the Talk Now fits: available_now with both lengths, the Request's instant_fit factor passes at send, authorization and acceptance, the attorney is busy while it is open, and a Hold placed right after the Talk Now's protected time closes its window at the Hold's start less the length and the recovery (earlier than before)",
    () => {
      const j = corrJurisdiction("SYN_P4_FIT_FAR", FIT_KEYS);
      const attorney = corrAttorney("Synthetic P4 Fit Far", [j]);
      corrBooking(attorney, j, dayInSlot(600));
      const listed =
        B(
          `select public.discovery_attorney_listed('${attorney.profile}', '${j}');`,
        ) === "t";
      assert.equal(listed, true, "the synthetic attorney is listed");
      const state = talkStateOf(attorney.profile, j);
      assert.equal(state.state, listed ? "available_now" : "schedule_only");
      if (listed) {
        assert.deepEqual(state.fitting, [30, 60]);
        assert.deepEqual(JSON.parse(lengthsOf(attorney.profile, j)), [
          [30, true, true],
          [60, true, true],
        ]);
      }
      assert.equal(
        B(`select public.discovery_available_now('${attorney.profile}');`),
        "t",
      );
      const r = corrRequest(attorney, j, "instant");
      assert.equal(talkStateOf(attorney.profile, j).state, "busy");
      corrAuthorize(r);
      const accepted = corrAccept(r);
      assert.equal(accepted.outcome, "accepted", accepted.line);
      const fits = factorsOf(r.id).filter((f) => f.factor === "instant_fit");
      assert.deepEqual(
        fits.map((f) => [f.stage, f.passed, f.reason]),
        [
          ["send", true, "fits"],
          ["authorization", true, "fits"],
          ["acceptance", true, "fits"],
        ],
      );
      const consultation = protectedOf(attorney.profile).find(
        (row) => row.source === accepted.consultation,
      );
      assert.ok(consultation, "the Talk Now is protected");
      const holdAt = new Date(
        Math.ceil(Date.parse(consultation.to) / 60000) * 60000,
      ).toISOString();
      const held = corrRequest(attorney, j, "scheduled", { slot: holdAt });
      assert.equal(held.state, "slot_held");
      const timing = (schema) =>
        JSON.parse(
          B(
            `select json_build_object('closes', t.closes_at)::text from ${schema}.consultation_timing('${accepted.consultation}', clock_timestamp()) as t;`,
          ),
        );
      const cut = Date.parse(holdAt) - (30 * 60 + 600) * 1000;
      assert.equal(Date.parse(timing("public").closes), cut);
      assert.ok(Date.parse(timing("legacy").closes) > cut);
      return { listed };
    },
  );
  await check(
    "FIT-P4-4 the two public reads are counted first by the public read rate limit, executable by anon and authenticated only, and answer durations only: the jurisdiction's hold period is the scheduled response window and its reservation (here the window), an unknown jurisdiction and attorney answer no row; the five internal functions are executable by no API role",
    () => {
      const j = corrJurisdiction("SYN_P4_HOLD_READ", {});
      const attorney = corrAttorney("Synthetic P4 Hold Read", [j]);
      const listedJurisdiction =
        B(`select public.discovery_jurisdiction_listed('${j}');`) === "t";
      assert.equal(listedJurisdiction, true);
      const period = as(
        "anon",
        null,
        `select coalesce(string_agg(coalesce(response_window_seconds::text, '-') || '|' || coalesce(payment_reservation_seconds::text, '-'), ','), '') from public.public_jurisdiction_hold_period('${j}');`,
        { db: BOOKING_DB },
      );
      assert.equal(
        period,
        listedJurisdiction
          ? `${SCHEDULED_WINDOW_SECONDS}|${SCHEDULED_WINDOW_SECONDS}`
          : "",
      );
      assert.equal(
        as(
          "anon",
          null,
          `select count(*) from public.public_jurisdiction_hold_period('${uid()}');`,
          { db: BOOKING_DB },
        ),
        "0",
      );
      assert.equal(lengthsOf(uid(), j), "[]");
      for (const [signature, roles] of [
        ["public_attorney_talk_now_lengths(uuid,uuid)", "anon,authenticated"],
        ["public_jurisdiction_hold_period(uuid)", "anon,authenticated"],
        ["scheduling_next_protected_start(uuid,timestamptz)", ""],
        ["scheduling_talk_now_fits(uuid,uuid,timestamptz,integer,text)", ""],
        ["scheduling_priced_durations(uuid,uuid,timestamptz)", ""],
        ["scheduling_talk_now_any_fit(uuid)", ""],
        ["talk_now_state(uuid,uuid)", ""],
        ["attorney_instant_status()", "authenticated"],
      ]) {
        assert.equal(
          B(
            `select coalesce(string_agg(r, ',' order by r), '') from unnest(array['anon','authenticated','service_role']) as r where has_function_privilege(r, 'public.${signature}', 'execute');`,
          ),
          roles,
          signature,
        );
      }
      for (const name of [
        "public_attorney_talk_now_lengths",
        "public_jurisdiction_hold_period",
      ]) {
        const body = B(
          `select prosrc from pg_proc where proname = '${name}' and pronamespace = 'public'::regnamespace;`,
        );
        const lines = body
          .split("\n")
          .map((line) => line.trim())
          .filter((line) => line !== "");
        assert.equal(
          lines[lines.indexOf("begin") + 1],
          `perform public.public_read_admit('${name}'); -- DEV-001 release 6 staging fixes P4`,
        );
      }
      return { listedJurisdiction, attorney: attorney.name };
    },
  );
}

// Model S (step 5): the reference values of the Model S group, a whole-week
// suggestion, and the model recomputed independently for an attorney whose
// response hours are the whole day (working time is wall time less the
// protected intervals; none here).
const MS_KEYS = Object.freeze({
  scheduled_payment_reservation_seconds: CORR_SCHEDULED_RESERVATION,
  scheduled_minimum_response_seconds: 600,
  scheduled_response_hours: P4_FULL.scheduled_response_hours,
  model_s_target_share_percent: 50,
  model_s_overnight_floor_seconds: 43200,
  model_s_overnight_working_cap_seconds: 3600,
});
const ALL_DAY = Object.freeze(
  Object.fromEntries(
    ["mon", "tue", "wed", "thu", "fri", "sat", "sun"].map((day) => [
      day,
      [["00:00", "24:00"]],
    ]),
  ),
);
const WEEKDAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];

const floorMinute = (ms) => Math.floor(ms / 60000) * 60000;
const ceilMinute = (ms) => Math.ceil(ms / 60000) * 60000;

// The model on continuous working time from t (seconds since the epoch in
// milliseconds, whole seconds) for a start s.
function modelS(t, s, { prep = 0, pre, ceiling, minimum, share, floor, cap }) {
  const X = floorMinute(s - (prep + pre) * 1000);
  const c = floorMinute(t + ceiling * 1000);
  const E = Math.min(X, c);
  const U = Math.max(0, (E - t) / 1000);
  if (E <= t || U < minimum) {
    return { outcome: "not_offered", X, E, U };
  }
  const UX = (X - t) / 1000;
  const T = Math.min(U, Math.max(minimum, Math.floor((UX * share) / 100)));
  const K0 = Math.min(floorMinute(t + floor * 1000), E);
  const r = t + Math.min(T, cap) * 1000;
  const K = Math.min(E, Math.max(K0, r));
  const target = Math.min(T, (K - t) / 1000);
  return {
    outcome: "offered",
    X,
    E,
    U,
    T,
    K,
    D: ceilMinute(t + target * 1000),
  };
}

const MS_MODEL = Object.freeze({
  pre: PRE_SLOT_SECONDS,
  ceiling: SCHEDULED_WINDOW_SECONDS,
  minimum: MS_KEYS.scheduled_minimum_response_seconds,
  share: MS_KEYS.model_s_target_share_percent,
  floor: MS_KEYS.model_s_overnight_floor_seconds,
  cap: MS_KEYS.model_s_overnight_working_cap_seconds,
});

const confirmHoursOf = (attorney, spans) =>
  asCorrAttorney(
    attorney,
    `select public.attorney_confirm_response_hours(${lit(spans)}::jsonb);`,
  );

const msStartsOf = (schema, attorney, jurisdiction, hours = 30) =>
  JSON.parse(
    B(
      `select coalesce(json_agg(s.slot_start order by s.slot_start), '[]')::text from ${schema}.booking_slot_starts('${attorney}', '${jurisdiction}', 30, now(), now() + interval '${hours} hours', 1000) as s;`,
    ),
  );

const slotProblemOf = (schema, attorney, jurisdiction, slot) =>
  B(
    `select coalesce(${schema}.scheduling_slot_problem('${attorney}', ${lit(slot)}::timestamptz, ${lit(slot)}::timestamptz + interval '30 minutes', '${jurisdiction}'), '-');`,
  );

// (Prefixed: an empty answer is otherwise indistinguishable from the session
// lines' output.)
const previewOf = (client, referral, slot) =>
  asCorrClient(
    client,
    `select '=' || coalesce(string_agg(outcome || '|' || coalesce(model_s_latest::text, ''), ','), '') from public.client_referral_deadline_preview(${lit(referral)}, ${lit(slot)}::timestamptz);`,
  ).slice(1);

// A start the attorney offers (booking_slot_starts) at least the given hours
// away.
function msStart(attorney, jurisdiction, hours) {
  const starts = msStartsOf("public", attorney.profile, jurisdiction, 30);
  const at = starts.find(
    (start) => Date.parse(start) >= Date.now() + hours * 3600000,
  );
  assert.ok(at, `an offered start at least ${hours} hours away`);
  return at;
}

async function p4ModelSChecks() {
  await check(
    "MS-P4-1 the model's arithmetic on fixed spans: a weekly schedule becomes absolute spans on the attorney's clock (a span whose boundary falls in a daylight-saving gap or overlap is dropped for that date), working seconds and reach count only working time, and the model gives exactly the reference values (the overnight cap holding the deadline to the next morning's first working hour; a cut-off with too little working time is not offered)",
    () => {
      const week = {
        mon: [["09:00", "17:00"]],
        tue: [
          ["09:00", "12:00"],
          ["13:00", "24:00"],
        ],
        wed: [],
      };
      assert.equal(
        B(
          `select public.scheduling_weekly_spans(${lit(week)}::jsonb, 'America/New_York', '2026-12-07 00:00Z', '2026-12-10 00:00Z')::text;`,
        ),
        '{["2026-12-07 14:00:00+00","2026-12-07 22:00:00+00"),["2026-12-08 14:00:00+00","2026-12-08 17:00:00+00"),["2026-12-08 18:00:00+00","2026-12-09 05:00:00+00")}',
      );
      // 2026-03-08 02:00 does not exist in New York; 2026-11-01 01:00 is
      // ambiguous: each span is dropped for that date only.
      assert.equal(
        B(
          `select public.scheduling_weekly_spans('{"sun": [["02:30", "04:00"], ["10:00", "11:00"]]}'::jsonb, 'America/New_York', '2026-03-08 00:00Z', '2026-03-09 00:00Z')::text;`,
        ),
        '{["2026-03-08 14:00:00+00","2026-03-08 15:00:00+00")}',
      );
      assert.equal(
        B(
          `select public.scheduling_weekly_spans('{"sun": [["01:30", "03:00"], ["10:00", "11:00"]]}'::jsonb, 'America/New_York', '2026-11-01 00:00Z', '2026-11-02 00:00Z')::text;`,
        ),
        '{["2026-11-01 15:00:00+00","2026-11-01 16:00:00+00")}',
      );
      assert.equal(
        B(
          `select public.scheduling_weekly_spans(null, 'UTC', now(), now() + interval '1 day')::text || '|' || public.scheduling_weekly_spans('{}'::jsonb, null, now(), now() + interval '1 day')::text;`,
        ),
        "{}|{}",
      );
      const spans =
        "'{[2026-12-07 10:00Z,2026-12-07 11:00Z),[2026-12-07 12:00Z,2026-12-07 13:00Z)}'::tstzmultirange";
      assert.equal(
        B(
          `select public.scheduling_working_seconds(${spans}, '2026-12-07 10:30Z', '2026-12-07 12:30Z') || '|' || public.scheduling_working_reach(${spans}, '2026-12-07 10:30Z', 3600)::text || '|' || public.scheduling_working_reach(${spans}, '2026-12-07 10:30Z', 0)::text || '|' || coalesce(public.scheduling_working_reach(${spans}, '2026-12-07 10:30Z', 7200)::text, 'never');`,
        ),
        "3600|2026-12-07 12:30:00+00|2026-12-07 10:30:00+00|never",
      );
      const compute = (floor, minimum) =>
        JSON.parse(
          B(
            `with s as (select public.scheduling_weekly_spans(${lit(week)}::jsonb, 'America/New_York', '2026-12-07 20:00Z', '2026-12-10 00:00Z') as sp)
             select row_to_json(c)::text from s, public.scheduling_model_s_compute(s.sp, '2026-12-07 20:00:17.25Z', '2026-12-09 15:00Z', 0, 900, 86400, ${minimum}, 50, ${floor}, 7200) as c;`,
          ),
        );
      // t is 15:00:17 on Monday in New York, the start 10:00 on Wednesday: the
      // cut-off is the ceiling (Tuesday 15:00), 25183 working seconds; the cap
      // (two working hours) is reached 17 seconds into Tuesday's first hour.
      const offered = compute(0, 3600);
      assert.equal(offered.outcome, "offered");
      assert.equal(
        Date.parse(offered.deadline),
        Date.parse("2026-12-08T14:01:00Z"),
      );
      assert.equal(
        Date.parse(offered.cutoff),
        Date.parse("2026-12-08T20:00:00Z"),
      );
      assert.equal(offered.working_seconds, 25183);
      assert.deepEqual(
        [
          Date.parse(offered.snapshot.t),
          Date.parse(offered.snapshot.X),
          offered.snapshot.T,
          Date.parse(offered.snapshot.K),
        ],
        [
          Date.parse("2026-12-07T20:00:17Z"),
          Date.parse("2026-12-09T14:45:00Z"),
          25183,
          Date.parse("2026-12-08T14:00:17Z"),
        ],
      );
      // An overnight floor past the cap's reach changes nothing here; a
      // minimum above the cut-off's working time is not offered.
      assert.equal(compute(36000, 3600).deadline, offered.deadline);
      const refused = compute(0, 25184);
      assert.deepEqual(
        [refused.outcome, refused.deadline, refused.working_seconds],
        ["not_offered", null, 25183],
      );
      return { deadline: offered.deadline };
    },
  );
  await check(
    "MS-P4-2 without the Model S group the model is disabled and nothing changes: the slot answers and the offered starts equal the legacy functions', and a paid scheduled Request's deadline, Hold and audit carry no model_s",
    () => {
      const j = corrJurisdiction("SYN_P4_MS_OFF", {
        scheduled_payment_reservation_seconds: CORR_SCHEDULED_RESERVATION,
        scheduled_minimum_response_seconds: 600,
      });
      const attorney = corrAttorney("Synthetic P4 Model S Off", [j]);
      const starts = msStartsOf("public", attorney.profile, j);
      assert.ok(starts.length > 0);
      assert.deepEqual(starts, msStartsOf("legacy", attorney.profile, j));
      for (const slot of [starts[0], starts[starts.length - 1], corrSlot(5)]) {
        assert.equal(
          slotProblemOf("public", attorney.profile, j, slot),
          slotProblemOf("legacy", attorney.profile, j, slot),
        );
      }
      assert.equal(
        B(
          `select m.outcome from public.scheduling_model_s('${attorney.profile}', '${j}', now(), ${lit(starts[0])}::timestamptz, null) as m;`,
        ),
        "disabled",
      );
      const r = corrRequest(attorney, j, "scheduled", { slot: starts[2] });
      corrAuthorize(r);
      const [audit] = auditsOf(r.id, "consultation_request.payment_authorized");
      assert.equal("model_s" in audit.after, false);
      assert.equal(corrRow(r.id).state, "awaiting_attorney");
      return { starts: starts.length };
    },
  );
  await check(
    "MS-P4-3 with the Model S group an attorney who has not confirmed response hours (or confirmed none) receives no scheduled request: no start is offered (legacy offers some), the slot answer is not_receiving, request creation refuses not_available (not_receiving) and the Review's preview says not_receiving",
    () => {
      const j = corrJurisdiction("SYN_P4_MS_NONE", MS_KEYS);
      const attorney = corrAttorney("Synthetic P4 Model S None", [j]);
      assert.deepEqual(msStartsOf("public", attorney.profile, j), []);
      const legacy = msStartsOf("legacy", attorney.profile, j);
      assert.ok(legacy.length > 0);
      const slot = legacy[legacy.length - 1];
      assert.equal(
        slotProblemOf("public", attorney.profile, j, slot),
        "not_receiving",
      );
      const client = bookingClient(booking.area);
      assert.equal(
        corrLine(client, attorney, j, "scheduled", { slot }),
        "not_available||not_receiving",
      );
      const other = bookingClient(booking.area);
      const referral = corrReferral(other, attorney, j, "scheduled");
      assert.equal(previewOf(other, referral, slot), "not_receiving|");
      assert.equal(confirmHoursOf(attorney, {}), "applied");
      assert.deepEqual(msStartsOf("public", attorney.profile, j), []);
      assert.equal(
        slotProblemOf("public", attorney.profile, j, slot),
        "not_receiving",
      );
      assert.equal(previewOf(other, referral, slot), "not_receiving|");
      return { legacy: legacy.length };
    },
  );
  await check(
    "MS-P4-4 with response hours only three days ahead, no start leaves the minimum working time before its cut-off (the ceiling from the listing reach): none is offered, the slot answer is not_offered and request creation refuses not_available (not_offered)",
    () => {
      const j = corrJurisdiction("SYN_P4_MS_LATER", MS_KEYS);
      const attorney = corrAttorney("Synthetic P4 Model S Later", [j]);
      const later = WEEKDAYS[new Date(Date.now() + 3 * 86400000).getUTCDay()];
      assert.equal(
        confirmHoursOf(attorney, { [later]: [["00:00", "24:00"]] }),
        "applied",
      );
      assert.deepEqual(msStartsOf("public", attorney.profile, j), []);
      const legacy = msStartsOf("legacy", attorney.profile, j);
      const slot = legacy[legacy.length - 1];
      assert.equal(
        slotProblemOf("public", attorney.profile, j, slot),
        "not_offered",
      );
      assert.equal(
        corrLine(bookingClient(booking.area), attorney, j, "scheduled", {
          slot,
        }),
        "not_available||not_offered",
      );
      return { weekday: later };
    },
  );
  await check(
    "MS-P4-5 with the attorney receiving all day, every offered start is offered by the model at the listing reach; the Review's preview is the latest deadline; at the payment confirmation the deadline and the Hold become D (the model recomputed independently from the audited t), within the integrity bound (D <= X <= start less the pre-slot interval, D <= t + ceiling) and no later than the preview",
    () => {
      const j = corrJurisdiction("SYN_P4_MS_ON", MS_KEYS);
      const attorney = corrAttorney("Synthetic P4 Model S On", [j]);
      assert.equal(confirmHoursOf(attorney, ALL_DAY), "applied");
      const starts = msStartsOf("public", attorney.profile, j);
      assert.ok(starts.length > 0);
      const reach = B(
        `select to_timestamp(floor(extract(epoch from public.scheduling_model_s_reach('${j}', now()))))::text;`,
      );
      for (const start of starts.slice(0, 12)) {
        assert.equal(
          B(
            `select m.outcome from public.scheduling_model_s('${attorney.profile}', '${j}', ${lit(reach)}::timestamptz, ${lit(start)}::timestamptz, null) as m;`,
          ),
          "offered",
          start,
        );
        assert.equal(slotProblemOf("public", attorney.profile, j, start), "-");
      }
      const slot = msStart(attorney, j, 5);
      const client = bookingClient(booking.area);
      const referral = corrReferral(client, attorney, j, "scheduled");
      const [previewOutcome, previewLatest] = previewOf(
        client,
        referral,
        slot,
      ).split("|");
      assert.equal(previewOutcome, "offered");
      assert.equal(previewOf(bookingClient(booking.area), referral, slot), "");
      const created = asCorrClient(
        client,
        `select outcome || '|' || coalesce(request_id::text, '') || '|' || coalesce(problem, '') from public.request_create(${lit(referral)}, 'scheduled', 'synthetic_video', 30, ${lit(slot)}::timestamptz, null::text);`,
      );
      const [outcome, id] = created.split("|");
      assert.equal(outcome, "created", created);
      const r = { client, attorney, jurisdiction: j, ...corrRow(id) };
      assert.equal(r.state, "slot_held");
      // The request page's preview in the payment step: the window, the
      // pre-slot interval and D at the latest confirmation (its deadline).
      const requestPreview = (who) =>
        asCorrClient(
          who,
          `select '=' || coalesce(string_agg(response_window_seconds || '|' || hold_pre_slot_interval_seconds || '|' || coalesce(model_s_latest::text, ''), ','), '') from public.client_request_response_preview(${lit(r.id)});`,
        ).slice(1);
      const [windowSeconds, preSlot, requestLatest] =
        requestPreview(client).split("|");
      assert.deepEqual(
        [Number(windowSeconds), Number(preSlot)],
        [SCHEDULED_WINDOW_SECONDS, PRE_SLOT_SECONDS],
      );
      assert.equal(requestPreview(bookingClient(booking.area)), "");
      corrAuthorize(r);
      const after = corrRow(r.id);
      assert.equal(after.state, "awaiting_attorney");
      const [audit] = auditsOf(r.id, "consultation_request.payment_authorized");
      const snapshot = audit.after.model_s;
      assert.ok(snapshot, "the audit records model_s");
      const expected = modelS(
        Date.parse(snapshot.t),
        Date.parse(slot),
        MS_MODEL,
      );
      assert.equal(expected.outcome, "offered");
      assert.deepEqual(
        ["X", "E", "K", "D"].map((key) => Date.parse(snapshot[key])),
        ["X", "E", "K", "D"].map((key) => expected[key]),
      );
      assert.deepEqual([snapshot.U, snapshot.T], [expected.U, expected.T]);
      assert.equal(Date.parse(after.response_deadline_at), expected.D);
      assert.equal(Date.parse(after.hold_expires_at), expected.D);
      assert.ok(expected.D <= expected.X);
      assert.ok(expected.X <= Date.parse(slot) - PRE_SLOT_SECONDS * 1000);
      assert.ok(
        expected.D <= Date.parse(snapshot.t) + SCHEDULED_WINDOW_SECONDS * 1000,
      );
      assert.ok(
        expected.D <= Date.parse(previewLatest),
        "no later than the preview",
      );
      assert.ok(
        expected.D <= Date.parse(requestLatest),
        "no later than the request page's preview",
      );
      return {
        deadline: after.response_deadline_at,
        preview: previewLatest,
        requestPreview: requestLatest,
      };
    },
  );
  await check(
    "MS-P4-5b P4 completion: at the payment confirmation the Model S deadline is D even beyond the Hold window (D replaces the earlier bound; the Request guard admits it, the Hold follows), and the confirmation takes the per-attorney lock before the Talk Now fit and the model read the protected intervals",
    () => {
      // A Hold window (1 hour) shorter than the scheduled ceiling (3 hours).
      const j = corrJurisdiction("SYN_P4_MS_HOLD", {
        ...MS_KEYS,
        hold_response_window_seconds: 3600,
      });
      const attorney = corrAttorney("Synthetic P4 Model S Hold", [j]);
      assert.equal(confirmHoursOf(attorney, ALL_DAY), "applied");
      const slot = msStart(attorney, j, 5);
      const r = corrRequest(attorney, j, "scheduled", { slot });
      assert.equal(r.state, "slot_held");
      corrAuthorize(r);
      const after = corrRow(r.id);
      assert.equal(after.state, "awaiting_attorney");
      const [audit] = auditsOf(r.id, "consultation_request.payment_authorized");
      const snapshot = audit.after.model_s;
      assert.ok(snapshot, "the audit records model_s");
      const t = Date.parse(snapshot.t);
      const expected = modelS(t, Date.parse(slot), MS_MODEL);
      assert.equal(expected.outcome, "offered");
      assert.equal(Date.parse(snapshot.D), expected.D);
      assert.ok(expected.D > t + 3600 * 1000, "D is beyond the Hold window");
      assert.equal(Date.parse(after.response_deadline_at), expected.D);
      assert.equal(Date.parse(after.hold_expires_at), expected.D);
      assert.ok(expected.D <= t + SCHEDULED_WINDOW_SECONDS * 1000);
      assert.ok(expected.D <= Date.parse(slot) - PRE_SLOT_SECONDS * 1000);
      // Without Model S the Hold window still bounds the extension.
      const plain = corrJurisdiction("SYN_P4_MS_HOLD_OFF", {
        scheduled_payment_reservation_seconds: CORR_SCHEDULED_RESERVATION,
        hold_response_window_seconds: 3600,
      });
      const other = corrAttorney("Synthetic P4 Hold Window", [plain]);
      const legacy = corrRequest(other, plain, "scheduled", {
        slot: corrSlot(60 * 6),
      });
      corrAuthorize(legacy);
      const legacyAfter = corrRow(legacy.id);
      assert.equal(legacyAfter.state, "awaiting_attorney");
      const [legacyAudit] = auditsOf(
        legacy.id,
        "consultation_request.payment_authorized",
      );
      assert.equal(legacyAudit.after.model_s, undefined);
      assert.ok(
        Date.parse(legacyAfter.response_deadline_at) <=
          Date.parse(legacyAudit.occurred_at) + 3600 * 1000 + 1000,
        "the Hold window bounds a deadline without Model S",
      );
      // The lock comes first in the confirmation's advance.
      const body = B(
        "select pg_get_functiondef('public.payment_advance_request(public.payment_transactions)'::regprocedure);",
      );
      const lock = body.indexOf(
        "perform public.scheduling_lock_attorney(v_request.selected_attorney_id);",
      );
      assert.ok(lock > 0, "the lock is taken");
      assert.ok(lock < body.indexOf("public.scheduling_evaluate_bookability("));
      assert.ok(lock < body.indexOf("public.scheduling_model_s("));
      assert.doesNotMatch(
        body.slice(body.indexOf("if v_model_s_outcome = 'offered' then")),
        /least\(\s*v_model_s_deadline,\s*v_now \+/,
      );
      return {
        t: snapshot.t,
        deadline: after.response_deadline_at,
        legacyDeadline: legacyAfter.response_deadline_at,
      };
    },
  );
  await check(
    "MS-P4-6 an attorney who stops receiving (confirms no response hours) before the payment is confirmed is never sent the Request: it ends not sent (not_receiving), its Hold is released and the client sees it as not sent; a start the model no longer offers at the confirmation ends not sent (not_offered), and the client's own not-sent reason read says which (P4 completion)",
    () => {
      const j = corrJurisdiction("SYN_P4_MS_STOP", MS_KEYS);
      const attorney = corrAttorney("Synthetic P4 Model S Stop", [j]);
      assert.equal(confirmHoursOf(attorney, ALL_DAY), "applied");
      const r = corrRequest(attorney, j, "scheduled", {
        slot: msStart(attorney, j, 5),
      });
      assert.equal(confirmHoursOf(attorney, {}), "applied");
      corrAuthorize(r);
      const after = corrRow(r.id);
      assert.equal(after.state, "expired");
      assert.ok(after.hold_released_at, "the Hold is released");
      const [expired] = auditsOf(r.id, "consultation_request.expired");
      assert.equal(expired.reason, "not_receiving");
      assert.equal(expired.after.not_sent, true);
      assert.equal(decisionOf(r).split("|")[0], "expired");
      // P4 completion (4.5): the client's not-sent reason (other: the
      // paid note), for the client's own Request only.
      assert.equal(notSentReasonOf(r.client, r.id), "other");
      assert.equal(notSentReasonOf(bookingClient(booking.area), r.id), "none");
      // A start the model no longer offers at the confirmation: not_offered
      // (the client reads "That time is no longer available"): offered with
      // the whole day as response hours, then the hours move to a day three
      // days ahead before the confirmation.
      assert.equal(confirmHoursOf(attorney, ALL_DAY), "applied");
      const gone = corrRequest(attorney, j, "scheduled", {
        slot: msStart(attorney, j, 5),
      });
      assert.equal(notSentReasonOf(gone.client, gone.id), "none");
      const later = WEEKDAYS[new Date(Date.now() + 3 * 86400000).getUTCDay()];
      assert.equal(
        confirmHoursOf(attorney, { [later]: [["00:00", "24:00"]] }),
        "applied",
      );
      corrAuthorize(gone);
      assert.equal(corrRow(gone.id).state, "expired");
      const [goneEnd] = auditsOf(gone.id, "consultation_request.expired");
      assert.equal(goneEnd.reason, "not_offered");
      assert.equal(decisionOf(gone), "expired|not_sent");
      assert.equal(notSentReasonOf(gone.client, gone.id), "not_offered");
      assert.equal(
        as(
          "anon",
          null,
          `select count(*) from public.client_request_not_sent_reason('${gone.id}');`,
          { db: BOOKING_DB },
        ),
        "ERROR 42501",
      );
      return { decision: decisionOf(r), gone: decisionOf(gone) };
    },
  );
  await check(
    "MS-P4-7 under the at-acceptance payment flow the Request reaches the attorney at creation: its deadline is D at the creation (never beyond the window) and its Hold expires exactly then",
    () => {
      const j = corrJurisdiction(
        "SYN_P4_MS_ACCEPT",
        MS_KEYS,
        "at_attorney_acceptance",
      );
      const attorney = corrAttorney("Synthetic P4 Model S Accept", [j]);
      assert.equal(confirmHoursOf(attorney, ALL_DAY), "applied");
      const slot = msStart(attorney, j, 5);
      const before = Math.floor(Date.now() / 1000) * 1000;
      const r = corrRequest(attorney, j, "scheduled", { slot });
      const after = Math.floor(Date.now() / 1000) * 1000;
      assert.equal(r.state, "awaiting_attorney");
      const deadline = Date.parse(r.response_deadline_at);
      assert.equal(Date.parse(r.hold_expires_at), deadline);
      const low = modelS(before, Date.parse(slot), MS_MODEL).D;
      const high = modelS(after, Date.parse(slot), MS_MODEL).D;
      assert.ok(
        deadline >= low && deadline <= high,
        `${low} <= ${deadline} <= ${high}`,
      );
      assert.ok(
        deadline <= Date.parse(r.created_at) + SCHEDULED_WINDOW_SECONDS * 1000,
      );
      return { deadline: r.response_deadline_at };
    },
  );
  await check(
    "MS-P4-8 the two previews are the caller's own only and the ten Model S functions are executable by no API role except the two previews (authenticated)",
    () => {
      for (const [signature, roles] of [
        ["client_referral_deadline_preview(uuid,timestamptz)", "authenticated"],
        ["client_request_response_preview(uuid)", "authenticated"],
        ["scheduling_weekly_spans(jsonb,text,timestamptz,timestamptz)", ""],
        ["scheduling_response_spans(uuid,uuid,timestamptz,timestamptz)", ""],
        [
          "scheduling_working_spans(uuid,uuid,timestamptz,timestamptz,uuid)",
          "",
        ],
        [
          "scheduling_working_seconds(tstzmultirange,timestamptz,timestamptz)",
          "",
        ],
        ["scheduling_working_reach(tstzmultirange,timestamptz,bigint)", ""],
        [
          "scheduling_model_s_compute(tstzmultirange,timestamptz,timestamptz,integer,integer,integer,integer,integer,integer,integer)",
          "",
        ],
        ["scheduling_model_s(uuid,uuid,timestamptz,timestamptz,uuid)", ""],
        ["scheduling_model_s_reach(uuid,timestamptz)", ""],
      ]) {
        assert.equal(
          B(
            `select coalesce(string_agg(r, ',' order by r), '') from unnest(array['anon','authenticated','service_role']) as r where has_function_privilege(r, 'public.${signature}', 'execute');`,
          ),
          roles,
          signature,
        );
      }
      assert.equal(
        as(
          "anon",
          null,
          `select count(*) from public.client_referral_deadline_preview('${uid()}', now());`,
          { db: BOOKING_DB },
        ),
        "ERROR 42501",
      );
      return { functions: 10 };
    },
  );
}

// ---------------------------------------------------------------------------
// P4 step 6 (20261221060000): consultation reminders, the payment review
// notice and the two payment review safeguards (C4, C7). The global
// notification version is inserted only inside rolled-back transactions (the
// other checks keep the notification configuration they saw).
// ---------------------------------------------------------------------------

const NOTIFICATION_VERSION = (offsets) =>
  `insert into public.policy_versions (id, policy_type_code, jurisdiction_id, regulatory_mode_id, version_label, parameters, status, effective_from, development_only) values ('${uid()}', 'notification', null, null, 'synthetic-p4-reminders', ${lit({ critical_notification_types: [], acknowledgement_required_types: [], consultation_reminder_offsets_seconds: offsets })}::jsonb, 'draft', now() - interval '1 hour', true);`;

// The answer of the last statement of a rolled-back owner transaction (its
// lines start with "=").
const rolledBack = (statements) =>
  B(`begin;\n${statements}\nrollback;`)
    .split("\n")
    .filter((line) => line.startsWith("="))
    .map((line) => line.slice(1));

const ntBookingPlant = (b, startMinutes, createdAgo) =>
  `set session_replication_role = replica;
   update public.bookings set starts_at = now() + interval '${startMinutes} minutes', ends_at = now() + interval '${startMinutes + 30} minutes', created_at = now() - interval '${createdAgo}' where consultation_id = '${b.consultation}';
   set session_replication_role = origin;`;

const ntNotices = (sourceId, type) =>
  `select '=' || coalesce(json_agg(json_build_object('user', n.recipient_user_id, 'channel', n.channel, 'source', n.source_event_type, 'role', public.notification_recipient_role(n), 'link', public.notification_link_path(n)) order by n.channel, n.recipient_user_id), '[]'::json)::text from public.notifications as n where n.source_event_id = ${sourceId} and n.notification_type = '${type}';`;

async function p4NoticeChecks() {
  const reminderJurisdiction = corrJurisdiction("SYN_P4_REM", {});
  const reminder = (name) => {
    const attorney = corrAttorney(name, [reminderJurisdiction]);
    const b = corrBooking(
      attorney,
      reminderJurisdiction,
      dayInSlot(60 * 24 * 3),
    );
    b.booking = B(
      `select id from public.bookings where consultation_id = '${b.consultation}' and status = 'confirmed';`,
    );
    return b;
  };
  await check(
    "NT-P4-1 the vocabulary: the type check (v6 from P4 step 6; P2 step 5 replaced it by v7, keeping every v6 pair) admits the two new pairs only (a reminder's source names its offset; the review notice's source is the opened review item) and notification_types lists both",
    () => {
      assert.equal(
        B(
          `select string_agg(conname, ',' order by conname) from pg_constraint where conrelid = 'public.notifications'::regclass and conname like 'notifications_type_v%';`,
        ),
        LATEST_NOTIFICATION_TYPE_CHECK,
      );
      const types = JSON.parse(
        B(`select to_json(public.notification_types())::text;`),
      );
      assert.ok(types.includes("consultation_reminder"));
      assert.ok(types.includes("payment_review_opened"));
      const user = bookingAccount().user;
      const insert = (type, source) =>
        sqlstateOf(
          psql(
            `insert into public.notifications (recipient_user_id, notification_type, source_event_type, source_event_id, channel, state, critical, ack_required, sent_at, delivered_at, created_at) values ('${user}', '${type}', '${source}', '${uid()}', 'in_app', 'delivered', false, false, now(), now(), now());`,
            BOOKING_DB,
          ).stderr,
        );
      assert.equal(
        insert("consultation_reminder", "booking.reminder.900"),
        null,
      );
      assert.equal(
        insert("consultation_reminder", "booking.reminder.x"),
        "23514",
      );
      assert.equal(
        insert("consultation_reminder", "booking.confirmed"),
        "23514",
      );
      assert.equal(
        insert("payment_review_opened", "reconciliation_exception.opened"),
        null,
      );
      assert.equal(
        insert("payment_review_opened", "payment_refund.full"),
        "23514",
      );
      return { types: types.length };
    },
  );
  await check(
    "NT-P4-2 reminders: with no offsets configured nothing is sent (the sweep answers emitted 0); with offsets, only the most specific due offset is sent once to the client and the attorney (in-app and email, linking to each one's consultation page, audited), never for a Booking made after that offset, and a missed larger offset is never sent later",
    () => {
      const b = reminder("Reminder Attorney One");
      const plant = ntBookingPlant(b, 20, "2 days");
      assert.deepEqual(
        rolledBack(
          `${plant}
           select '=' || public.consultation_reminder_sweep()::text;
           ${ntNotices(`'${b.booking}'`, "consultation_reminder")}`,
        ),
        ['{"emitted": 0}', "[]"],
      );
      const [first, second, notices, audits] = rolledBack(
        `${plant}
         ${NOTIFICATION_VERSION([86400, 1800])}
         select '=' || public.consultation_reminder_sweep()::text;
         select '=' || public.consultation_reminder_sweep()::text;
         ${ntNotices(`'${b.booking}'`, "consultation_reminder")}
         select '=' || count(*) from public.audit_events where action_code = 'consultation_reminder.emitted' and resource_id = '${b.booking}' and (after_snapshot ->> 'offset_seconds')::integer = 1800;`,
      );
      assert.ok(JSON.parse(first).emitted >= 1, first);
      assert.equal(JSON.parse(second).emitted, 0, second);
      const rows = JSON.parse(notices);
      assert.equal(rows.length, 4, notices);
      const client = B(
        `select user_id from public.client_profiles where id = (select client_id from public.consultations where id = '${b.consultation}');`,
      );
      for (const row of rows) {
        assert.equal(row.source, "booking.reminder.1800");
        const role = row.user === client ? "client" : "attorney";
        assert.equal(row.role, role);
        assert.equal(row.link, `/${role}/consultations/${b.consultation}`);
      }
      assert.equal(audits, "1");
      // Made 5 minutes before a start 20 minutes away: the due offset
      // (1800) was already past when it was made.
      assert.deepEqual(
        rolledBack(
          `${ntBookingPlant(b, 20, "5 minutes")}
           ${NOTIFICATION_VERSION([86400, 1800])}
           select '=' || public.consultation_reminder_sweep()::text;
           ${ntNotices(`'${b.booking}'`, "consultation_reminder")}`,
        )[1],
        "[]",
      );
      return { first: JSON.parse(first), notices: rows.length };
    },
  );
  await check(
    "NT-P4-3 the recipient's choice: a client who turned reminders off gets the in-app reminder only (no email); the worker read answers the offset and the consultation page for a running delivery job of a reminder email while the Booking is confirmed and not started, and nothing otherwise",
    () => {
      const b = reminder("Reminder Attorney Two");
      const [notices, read, cancelled] = rolledBack(
        `${ntBookingPlant(b, 20, "2 days")}
         ${NOTIFICATION_VERSION([1800])}
         insert into public.notification_preferences (user_id, preference_code, enabled, updated_at)
           select c.user_id, 'consultation_reminders', false, now() from public.client_profiles as c where c.user_id = '${b.client.user}'
           on conflict (user_id, preference_code) do update set enabled = false;
         select public.consultation_reminder_sweep();
         ${ntNotices(`'${b.booking}'`, "consultation_reminder")}
         set session_replication_role = replica;
         update public.operational_jobs as j set state = 'running', locked_at = now(), locked_by = 'synthetic-worker', attempt_count = 1
           from public.notifications as n where n.id = j.subject_id and n.source_event_id = '${b.booking}' and n.channel = 'email';
         set session_replication_role = origin;
         select '=' || coalesce(json_agg(json_build_object('lead', e.lead_seconds, 'path', e.consultation_path))::text, '[]')
           from public.operational_jobs as j join public.notifications as n on n.id = j.subject_id, public.notification_reminder_email(j.id) as e
           where n.source_event_id = '${b.booking}' and n.channel = 'email';
         set session_replication_role = replica;
         update public.bookings set status = 'cancelled', cancelled_at = now() where id = '${b.booking}';
         set session_replication_role = origin;
         select '=' || count(*) from public.operational_jobs as j join public.notifications as n on n.id = j.subject_id, public.notification_reminder_email(j.id) as e
           where n.source_event_id = '${b.booking}' and n.channel = 'email';`,
      );
      const rows = JSON.parse(notices);
      const channels = rows.map((r) => `${r.role}:${r.channel}`).sort();
      assert.deepEqual(channels, [
        "attorney:email",
        "attorney:in_app",
        "client:in_app",
      ]);
      assert.deepEqual(JSON.parse(read), [
        { lead: 1800, path: `/attorney/consultations/${b.consultation}` },
      ]);
      assert.equal(cancelled, "0");
      return { channels };
    },
  );
  await check(
    "NT-P4-4 the payment review notice (H-6): a new review item of the four review types notifies the payment's client (in-app and email, linking to the client's own payment record); a reused open item and any other type notify nobody; the attorney is never notified",
    () => {
      const b = reminder("Review Attorney");
      const payment = B(
        `select id from public.payment_transactions where consultation_request_id = '${b.id}';`,
      );
      const [notices, reused, other] = rolledBack(
        `select public.payment_open_exception('payment_transaction', '${payment}', '${payment}', 'capture_failed', 'high', '{}'::jsonb);
         select public.payment_open_exception('payment_transaction', '${payment}', '${payment}', 'capture_failed', 'high', '{}'::jsonb);
         ${ntNotices(`(select id from public.reconciliation_exceptions where canonical_id = '${payment}' and exception_type = 'capture_failed')`, "payment_review_opened")}
         select '=' || count(*) from public.notifications where notification_type = 'payment_review_opened' and source_event_id in (select id from public.reconciliation_exceptions where canonical_id = '${payment}');
         select public.payment_open_exception('payment_transaction', '${payment}', '${payment}', 'reconciliation_mismatch', 'high', '{}'::jsonb);
         select '=' || count(*) from public.notifications where notification_type = 'payment_review_opened' and source_event_id in (select id from public.reconciliation_exceptions where canonical_id = '${payment}');`,
      );
      const rows = JSON.parse(notices);
      assert.deepEqual(
        rows.map((r) => [r.user, r.channel, r.role, r.link]),
        [
          [b.client.user, "email", "client", `/client/payments/${payment}`],
          [b.client.user, "in_app", "client", `/client/payments/${payment}`],
        ],
      );
      assert.equal(reused, "2");
      assert.equal(other, "2");
      return { notices: rows.length };
    },
  );
  await check(
    "NT-P4-5 C4: an authorization confirmed for a payment already being released without one is recorded as before and opens the review item authorization_after_lapse (high) once; no client notice",
    () => {
      const attorney = corrAttorney("Lapse Attorney", [reminderJurisdiction]);
      const r = corrRequest(attorney, reminderJurisdiction, "scheduled", {
        slot: dayInSlot(60 * 24 * 3),
      });
      const created = asCorrClient(
        r.client,
        `select outcome || '|' || coalesce(payment_transaction_id::text, '') from public.client_authorize_payment(${lit(r.id)});`,
      );
      const [outcome, payment] = created.split("|");
      assert.equal(outcome, "created", created);
      corrPlant(
        `update public.payment_transactions set state = 'release_pending' where id = '${payment}';`,
      );
      const total = Number(
        B(
          `select total_client_amount_minor from public.fee_calculations where consultation_request_id = '${r.id}';`,
        ),
      );
      const event = bookingEvent("payment_intent.amount_capturable_updated", {
        kind: "authorization_confirmed",
        payment_transaction_id: payment,
        payment_reference: payRef(),
        amount_minor: total,
        currency_code: "XTS",
      });
      assert.equal(event.processing, "applied", event.line);
      assert.equal(
        B(
          `select state || '|' || (authorized_at is not null) from public.payment_transactions where id = '${payment}';`,
        ),
        "release_pending|true",
      );
      assert.equal(
        B(
          `select string_agg(exception_type || ':' || severity || ':' || status, ',') from public.reconciliation_exceptions where canonical_id = '${payment}';`,
        ),
        "authorization_after_lapse:high:open",
      );
      assert.equal(
        B(
          `select count(*) from public.notifications where notification_type = 'payment_review_opened' and recipient_user_id = '${r.client.user}';`,
        ),
        "0",
      );
      return { payment };
    },
  );
  await check(
    "NT-P4-6 C7: a payment in capture_pending past capture_verification_seconds after its capture request opens capture_verification_overdue (high) once, with the Request, the Consultation, the request instant and the bound, and the client is told; without the key nothing is opened",
    () => {
      const verification = corrJurisdiction("SYN_P4_C7", {
        capture_verification_seconds: 600,
      });
      const attorney = corrAttorney("Capture Attorney", [verification]);
      const b = corrBooking(attorney, verification, dayInSlot(60 * 24 * 3));
      const unset = reminder("Capture Unset Attorney");
      const paymentOf = (r) =>
        B(
          `select id from public.payment_transactions where consultation_request_id = '${r.id}';`,
        );
      const payment = paymentOf(b);
      const other = paymentOf(unset);
      assert.equal(
        B(
          `select string_agg(state, ',' order by id) from public.payment_transactions where id in ('${payment}', '${other}');`,
        ),
        "capture_pending,capture_pending",
      );
      const sweep = () =>
        JSON.parse(B(`select public.capture_verification_sweep()::text;`))
          .opened;
      const overdue = (p) =>
        B(
          `select count(*) from public.reconciliation_exceptions where canonical_id = '${p}' and exception_type = 'capture_verification_overdue';`,
        );
      sweep();
      assert.equal(overdue(payment), "0");
      corrPlant(
        `update public.audit_events set occurred_at = occurred_at - interval '11 minutes' where resource_id in ('${payment}', '${other}') and action_code = 'payment.capture_requested';`,
      );
      assert.ok(sweep() >= 1);
      assert.equal(sweep(), 0);
      assert.equal(overdue(payment), "1");
      assert.equal(overdue(other), "0");
      const evidence = JSON.parse(
        B(
          `select evidence_reference::text from public.reconciliation_exceptions where canonical_id = '${payment}' and exception_type = 'capture_verification_overdue';`,
        ),
      );
      assert.equal(evidence.consultation_request_id, b.id);
      assert.equal(evidence.consultation_id, b.consultation);
      assert.ok(evidence.capture_requested_at && evidence.bound);
      assert.equal(
        B(
          `select count(*) from public.notifications where notification_type = 'payment_review_opened' and recipient_user_id = '${b.client.user}';`,
        ),
        "2",
      );
      return { evidence };
    },
  );
  await check(
    "NT-P4-7 privileges: the two sweeps and the trigger function are executable by no API role and the worker read by service_role only; the trigger fires after insert on reconciliation_exceptions for the four review types",
    () => {
      for (const [signature, roles] of [
        ["consultation_reminder_sweep()", ""],
        ["capture_verification_sweep()", ""],
        ["notification_review_opened()", ""],
        ["notification_reminder_email(uuid)", "service_role"],
      ]) {
        assert.equal(
          B(
            `select coalesce(string_agg(r, ',' order by r), '') from unnest(array['anon','authenticated','service_role']) as r where has_function_privilege(r, 'public.${signature}', 'execute');`,
          ),
          roles,
          signature,
        );
      }
      assert.match(
        B(
          `select pg_get_triggerdef(oid) from pg_trigger where tgname = 'reconciliation_exceptions_review_notification';`,
        ),
        /AFTER INSERT ON public\.reconciliation_exceptions FOR EACH ROW WHEN .*cancellation_payment_review.*outcome_payment_review.*capture_failed.*capture_verification_overdue.* EXECUTE FUNCTION (?:public\.)?notification_review_opened\(\)$/,
      );
      return { functions: 4 };
    },
  );
}

// ---------------------------------------------------------------------------
// P4 step 7 (20261221070000): the availability publish set and its preview.
// ---------------------------------------------------------------------------

const publishOf = (attorney, changes) =>
  asCorrAttorney(
    attorney,
    `select outcome || '|' || coalesce(replace(refusal, ':', '|'), '|') from public.attorney_publish_availability_set(${lit(changes)}::jsonb);`,
  );

const impactsOf = (attorney, changes) =>
  JSON.parse(
    asCorrAttorney(
      attorney,
      `select coalesce(json_agg(json_build_object('kind', kind, 'starts_at', starts_at, 'name', client_first_name) order by starts_at, kind), '[]'::json)::text from public.attorney_availability_impacts(${lit(changes)}::jsonb);`,
    ),
  );

const rulesOf = (attorney) =>
  B(
    `select coalesce(string_agg(id::text, ',' order by weekday, id), '') from public.availability_rules where attorney_id = '${attorney.profile}' and active;`,
  )
    .split(",")
    .filter(Boolean);

async function p4PublishChecks() {
  const jurisdiction = corrJurisdiction("SYN_P4_PUB", {});
  const future = (days) =>
    new Date(Date.now() + days * 86400000).toISOString().slice(0, 10);
  await check(
    "PUB-P4-1 a publish set applies every operation in order through the single commands (their audit events) under one audit event availability.publish_set naming each operation",
    () => {
      const attorney = corrAttorney("Publish Attorney One", [jurisdiction]);
      const before = rulesOf(attorney);
      const set = [
        {
          op: "add_rule",
          rule_kind: "one_time",
          timezone_name: "America/New_York",
          specific_date: future(20),
          local_start_time: "09:15",
          local_end_time: "10:45",
        },
        { op: "end_rule", rule_id: before[0] },
        {
          op: "add_blackout",
          starts_at: `${future(30)}T10:00:00Z`,
          ends_at: `${future(30)}T12:00:00Z`,
          reason_code: null,
        },
        { op: "set_zone", timezone_name: "Europe/Paris" },
      ];
      assert.equal(publishOf(attorney, set), "applied||");
      const after = rulesOf(attorney);
      assert.equal(after.length, before.length);
      assert.equal(after.includes(before[0]), false);
      assert.equal(
        B(
          `select count(*) from public.blackouts where attorney_id = '${attorney.profile}';`,
        ),
        "1",
      );
      assert.equal(
        B(
          `select timezone_name from public.attorney_time_zones where attorney_id = '${attorney.profile}';`,
        ),
        "Europe/Paris",
      );
      const audits = auditsOf(attorney.profile, "availability.publish_set");
      assert.equal(audits.length, 1);
      assert.deepEqual(
        audits[0].after.operations.map((o) => [o.index, o.op]),
        [
          [0, "add_rule"],
          [1, "end_rule"],
          [2, "add_blackout"],
          [3, "set_zone"],
        ],
      );
      assert.equal(audits[0].after.operations[1].id, before[0]);
      assert.equal(
        auditsOf(before[0], "availability_rule.deactivated").length,
        1,
      );
      return { operations: audits[0].after.operations.length };
    },
  );
  await check(
    "PUB-P4-2 a set whose fifth operation is refused applies nothing (refused, its index and the command's outcome); a malformed operation is refused as invalid; an empty, oversized or non-array set is invalid; a client is denied and anon cannot call it",
    () => {
      const attorney = corrAttorney("Publish Attorney Two", [jurisdiction]);
      const rules = rulesOf(attorney);
      const audits = () =>
        B(
          `select count(*) from public.audit_events where actor_user_id = '${attorney.user}' and action_code in ('availability_rule.created', 'availability_rule.deactivated', 'blackout.created', 'availability.publish_set', 'attorney_time_zone.set');`,
        );
      const quiet = audits();
      const blackout = {
        op: "add_blackout",
        starts_at: `${future(10)}T10:00:00Z`,
        ends_at: `${future(10)}T11:00:00Z`,
        reason_code: null,
      };
      assert.equal(
        publishOf(attorney, [
          { op: "end_rule", rule_id: rules[0] },
          { op: "end_rule", rule_id: rules[1] },
          blackout,
          { op: "set_zone", timezone_name: "Asia/Tokyo" },
          { op: "remove_blackout", blackout_id: uid() },
        ]),
        "refused|4|not_found",
      );
      assert.deepEqual(rulesOf(attorney), rules);
      assert.equal(
        B(
          `select count(*) from public.blackouts where attorney_id = '${attorney.profile}';`,
        ) +
          "|" +
          B(
            `select count(*) from public.attorney_time_zones where attorney_id = '${attorney.profile}';`,
          ),
        "0|0",
      );
      assert.equal(audits(), quiet);
      assert.equal(
        publishOf(attorney, [{ op: "add_rule", weekday: "x" }]),
        "refused|0|invalid",
      );
      assert.equal(
        publishOf(attorney, [blackout, { op: "unknown" }]),
        "refused|1|invalid",
      );
      assert.equal(
        publishOf(attorney, [blackout, { op: "end_rule", rule_id: "x" }]),
        "refused|1|invalid",
      );
      assert.equal(publishOf(attorney, []), "invalid||");
      assert.equal(publishOf(attorney, { op: "set_zone" }), "invalid||");
      assert.equal(
        publishOf(
          attorney,
          Array.from({ length: 101 }, () => blackout),
        ),
        "invalid||",
      );
      assert.equal(audits(), quiet);
      const client = bookingClient(booking.area);
      assert.equal(
        asCorrClient(
          client,
          `select outcome from public.attorney_publish_availability_set(${lit([blackout])}::jsonb);`,
        ),
        "denied",
      );
      assert.equal(
        as(
          "anon",
          null,
          `select outcome from public.attorney_publish_availability_set(${lit([blackout])}::jsonb);`,
          { db: BOOKING_DB },
        ),
        "ERROR 42501",
      );
      return { refused: 4 };
    },
  );
  await check(
    "PUB-P4-3 the preview lists the attorney's own confirmed Bookings and held Requests awaiting the attorney that the set would newly place outside the hours or inside time off (no client name), nothing for a set that leaves them covered, and nothing for anyone else",
    () => {
      const attorney = corrAttorney("Publish Attorney Three", [jurisdiction]);
      const slot = dayInSlot(60 * 24 * 3);
      const booked = corrBooking(attorney, jurisdiction, slot);
      const heldSlot = dayInSlot((Date.parse(slot) - Date.now()) / 60000 + 120);
      const held = corrRequest(attorney, jurisdiction, "scheduled", {
        slot: heldSlot,
      });
      corrAuthorize(held);
      assert.equal(corrRow(held.id).state, "awaiting_attorney");
      const all = rulesOf(attorney).map((id) => ({
        op: "end_rule",
        rule_id: id,
      }));
      const listed = impactsOf(attorney, all);
      assert.deepEqual(
        listed.map((i) => [i.kind, Date.parse(i.starts_at), i.name]),
        [
          ["booking", Date.parse(slot), null],
          ["held_request", Date.parse(heldSlot), null],
        ],
      );
      // Ending every rule but adding back an all-day rule on each date keeps
      // both covered.
      const dayRule = (at) => ({
        op: "add_rule",
        rule_kind: "one_time",
        timezone_name: "UTC",
        specific_date: at.slice(0, 10),
        local_start_time: "00:00",
        local_end_time: "24:00",
      });
      assert.deepEqual(
        impactsOf(attorney, [...all, dayRule(slot), dayRule(heldSlot)]),
        [],
      );
      assert.deepEqual(
        impactsOf(attorney, [
          {
            op: "add_blackout",
            starts_at: plus(slot, -5),
            ends_at: plus(slot, 5),
            reason_code: null,
          },
        ]).map((i) => i.kind),
        ["booking"],
      );
      assert.deepEqual(
        impactsOf(attorney, [{ op: "set_zone", timezone_name: "UTC" }]),
        [],
      );
      assert.deepEqual(
        impactsOf(attorney, [{ op: "end_rule", rule_id: "x" }]),
        [],
      );
      const other = corrAttorney("Publish Attorney Four", [jurisdiction]);
      assert.deepEqual(impactsOf(other, all), []);
      assert.equal(
        asCorrClient(
          booked.client,
          `select count(*) from public.attorney_availability_impacts(${lit(all)}::jsonb);`,
        ),
        "0",
      );
      return { listed: listed.length };
    },
  );
  await check(
    "PUB-P4-4 privileges: the publish set and the preview are executable by authenticated only, the set's window helper by no API role",
    () => {
      for (const [signature, roles] of [
        ["attorney_publish_availability_set(jsonb)", "authenticated"],
        ["attorney_availability_impacts(jsonb)", "authenticated"],
        ["scheduling_set_rule_windows(jsonb,date,date)", ""],
      ]) {
        assert.equal(
          B(
            `select coalesce(string_agg(r, ',' order by r), '') from unnest(array['anon','authenticated','service_role']) as r where has_function_privilege(r, 'public.${signature}', 'execute');`,
          ),
          roles,
          signature,
        );
      }
      return { functions: 3 };
    },
  );
}

// ---------------------------------------------------------------------------
// DEV-001 release 6 staging fixes, phase P2 (consultation timing, joining and
// ending; migrations 20261222010000 to 20261222050000), in the booking copy
// after every migration. Synthetic jurisdictions: P2R carries the five P2 keys
// (synthetic development values: the Staging reference values) and a room
// closing grace of 300 s; P2C the same under a flow capturing at completion;
// P2L none of them (the legacy model); P2X only one (policy_incomplete). Each
// scenario runs in one rolled-back owner transaction: the Booking's start S is
// planted relative to the transaction's whole minute and the time is driven
// through consultation_timing_advance with explicit instants (relative to S,
// or for Talk Now to the acceptance), so nothing depends on the time of day.
// The participants' commands run inside the same transaction as the request
// roles (set local role), at the real clock.
// ---------------------------------------------------------------------------

const P2_KEYS = Object.freeze({
  consultation_auto_start_seconds: 600,
  consultation_absence_report_seconds: 300,
  consultation_client_absence_evidence_seconds: 600,
  consultation_first_join_cutoff_seconds: 900,
  consultation_waiting_tolerance_seconds: 120,
});
const P2_GRACE = 300;
const P2_PRESENCE_WINDOW = 600;
const p2 = { attorneys: 0 };

// The pre-P2 definitions the legacy comparisons read (schema legacy_p2).
const P2_LEGACY_FUNCTIONS = Object.freeze([
  "consultation_timing",
  "consultation_nominal_end",
  "talk_now_state",
  "discovery_available_now",
]);

function p2LegacySnapshot() {
  B("create schema legacy_p2;");
  const definitions = B(
    `select string_agg(pg_get_functiondef(p.oid), E'\n;\n' order by p.proname, p.oid)
     from pg_proc as p join pg_namespace as n on n.oid = p.pronamespace
     where n.nspname = 'public' and (p.proname = any (${lit(`{${P2_LEGACY_FUNCTIONS.join(",")}}`)}::text[])
       or p.oid = 'public.scheduling_protected_intervals(uuid, timestamptz, timestamptz, uuid)'::regprocedure);`,
  );
  let copied = definitions.replace(
    /CREATE OR REPLACE FUNCTION public\./g,
    "CREATE OR REPLACE FUNCTION legacy_p2.",
  );
  for (const name of [
    ...P2_LEGACY_FUNCTIONS,
    "scheduling_protected_intervals",
  ]) {
    copied = copied.replace(
      new RegExp(`public\\.${name}\\(`, "g"),
      `legacy_p2.${name}(`,
    );
  }
  B(`${copied};`);
  B(
    "grant usage on schema legacy_p2 to authenticated; grant execute on all functions in schema legacy_p2 to authenticated;",
  );
}

function p2Attorney(jurisdiction) {
  p2.attorneys += 1;
  return corrAttorney(`P2 Synthetic Attorney ${p2.attorneys}`, [jurisdiction]);
}

// A scheduled Consultation booked through the real paths, the given days
// ahead (whole quarter hours inside one availability window).
function p2Booking(jurisdiction, attorney, days = 1, client = undefined) {
  const slot = dayInSlot(days * 24 * 60);
  const r = corrRequest(attorney, jurisdiction, "scheduled", {
    slot,
    ...(client ? { client } : {}),
  });
  const payment = corrAuthorize(r);
  const accepted = corrAccept(r);
  assert.equal(accepted.outcome, "accepted", accepted.line);
  if (jurisdiction !== p2.C) {
    p2Capture(payment);
  }
  return { ...r, slot, payment, consultation: accepted.consultation };
}

// The capture under a flow capturing at the attorney's acceptance (the
// provider's confirmation), so the payment is ready.
function p2Capture(payment) {
  const state = () =>
    B(
      `select state from public.payment_transactions where id = '${payment.payment}';`,
    );
  if (state() === "authorized") {
    assert.equal(
      B(`select public.payment_request_capture('${payment.payment}');`),
      "capture_requested",
    );
  }
  if (state() !== "captured") {
    const captured = bookingEvent("payment_intent.succeeded", {
      kind: "capture_confirmed",
      payment_reference: payment.reference,
      amount_minor: payment.total,
      currency_code: "XTS",
    });
    assert.equal(captured.processing, "applied", captured.line);
  }
  assert.equal(state(), "captured");
}

// A Talk Now accepted through the real paths and captured.
function p2TalkNow(attorney, jurisdiction) {
  const r = corrRequest(attorney, jurisdiction, "instant", { duration: 30 });
  const payment = corrAuthorize(r);
  const accepted = corrAccept(r);
  assert.equal(accepted.outcome, "accepted", accepted.line);
  p2Capture(payment);
  return { ...r, payment, consultation: accepted.consultation };
}

// Inside one owner transaction: the Booking's start planted at S (the
// transaction's whole minute plus the minutes given; p2_s holds S) and the
// Consultation made ready by consultation_ready_if_due (the reference row
// frozen there). The payment's ready instant is moved before S (the
// payment was ready before the planted start). Statements given in before
// run just ahead of the ready check. Its answer is the first "=" line.
const p2Ready = (b, minutes = 5, before = "") => `
create temp table p2_s on commit drop as select date_trunc('minute', now()) + make_interval(mins => ${minutes}) as s;
${p2Move(b, 0)}
set session_replication_role = replica;
update public.payment_transactions set authorized_at = least(authorized_at, (select s from p2_s) - interval '2 hours'), captured_at = case when captured_at is null then null else least(captured_at, (select s from p2_s) - interval '1 hour') end where consultation_request_id = '${b.id}';
set session_replication_role = origin;
${before}
select '=' || public.consultation_ready_if_due('${b.consultation}', false);`;

// Another confirmed Booking of the scenario moved to S plus the minutes given.
const p2Move = (b, minutesAfterS) => `
set session_replication_role = replica;
update public.bookings set starts_at = (select s from p2_s) + make_interval(mins => ${minutesAfterS}), ends_at = (select s from p2_s) + make_interval(mins => ${minutesAfterS} + 30) where consultation_id = '${b.consultation}';
set session_replication_role = origin;`;

// Talk Now: p2_s holds the frozen acceptance instant.
const p2TalkBase = (t) =>
  `create temp table p2_s on commit drop as select accepted_at as s from public.consultation_timings where consultation_id = '${t.consultation}';`;

const p2At = (seconds) =>
  `((select s from p2_s) + make_interval(secs => ${seconds}))`;
const p2Span = (c, party, from, to) =>
  `insert into public.consultation_presence_spans (consultation_id, party, first_seen_at, last_seen_at) values ('${c}', '${party}', ${p2At(from)}, ${p2At(to)});`;
const p2SpanNow = (c, party, fromAgo, toAgo = 0) =>
  `insert into public.consultation_presence_spans (consultation_id, party, first_seen_at, last_seen_at) values ('${c}', '${party}', clock_timestamp() - make_interval(secs => ${fromAgo}), clock_timestamp() - make_interval(secs => ${toAgo}));`;
const p2Advance = (c, seconds) =>
  `select '=' || public.consultation_timing_advance('${c}', ${p2At(seconds)}, null, 'system', 'proof');`;
const p2AdvanceNow = (c) =>
  `select '=' || public.consultation_timing_advance('${c}', clock_timestamp(), null, 'system', 'proof');`;
// The media room opened (the worker's record) at the given instant.
const p2RoomOpened = (c, seconds) => `
set session_replication_role = replica;
update public.media_rooms set state = 'open' where consultation_id = '${c}';
set session_replication_role = origin;
insert into public.audit_events (actor_user_id, actor_type, action_code, resource_type, resource_id, before_snapshot, after_snapshot, reason_code, policy_references, jurisdiction_id, occurred_at)
  select null, 'system', 'media_room.opened', 'media_room', m.id, null, '{}'::jsonb, 'synthetic_opened', null, null, ${p2At(seconds)}
  from public.media_rooms as m where m.consultation_id = '${c}';`;

// The stored facts, relative to S (seconds).
const p2Rel = (expression) =>
  `extract(epoch from (${expression} - p.s))::float8`;
const p2Facts = (c) =>
  `select '=' || json_build_object(
     'state', c.state, 'outcome', c.outcome_code, 'started', ${p2Rel("c.started_at")}, 'ended', ${p2Rel("c.ended_at")},
     'P', ${p2Rel("t.paid_start_at")}, 'kind', t.start_kind, 'E', ${p2Rel("t.fixed_end_at")}, 'cutoff', ${p2Rel("t.first_join_cutoff_at")},
     'R', ${p2Rel("t.latest_full_start_at")}, 'available', ${p2Rel("t.availability_end_at")},
     'observation', t.attorney_observation, 'observed', ${p2Rel("t.attorney_observed_at")},
     'reported', ${p2Rel("t.absence_reported_at")}, 'superseded', t.absence_report_superseded,
     'opportunity', t.opportunity_end_reason, 'opportunity_at', ${p2Rel("t.opportunity_ended_at")},
     'rule', t.review_rule, 'flagged', ${p2Rel("t.review_flagged_at")}, 'case', t.review_exception_id is not null,
     'first_join', ${p2Rel("t.client_first_joined_at")}, 'absence', ${p2Rel("t.client_absence_recorded_at")},
     'session', ${p2Rel("t.session_ended_at")}, 'session_reason', t.session_end_reason,
     'joinable', ${p2Rel("t.joinable_at")}, 'grace', ${p2Rel("t.grace_end_at")}, 'arrival', ${p2Rel("t.arrival_deadline_at")},
     'readiness', ${p2Rel("t.readiness_at")}, 'wait', t.wait_kind, 'wait_until', ${p2Rel("t.wait_until_at")},
     'second', ${p2Rel("t.second_opportunity_end_at")}, 'verification', ${p2Rel("t.verification_deadline_at")},
     'ready_by', ${p2Rel("t.ready_by_at")}, 'recovery', t.recovery_choice
   )::text
   from public.consultations as c join public.consultation_timings as t on t.consultation_id = c.id cross join p2_s as p
   where c.id = '${c}';`;

const p2Session = (account, aal, claims) =>
  sessionLines("authenticated", account.auth, { aal, claims }).join("\n");
// A participant's command inside the owner transaction (back to the owner
// afterwards).
const p2AsClient = (client, statement) =>
  `${p2Session(client, "aal1", {})}\n${statement}\nreset role;`;
const p2AsAttorney = (attorney, statement) =>
  `${p2Session(attorney, "aal2", {
    session_id: attorney.session,
    exp: Math.floor(Date.now() / 1000) + 3600,
  })}\n${statement}\nreset role;`;

// Operations staff of the booking copy (manage_consultation_operations,
// global).
function p2Staff() {
  p2.staff ??= (() => {
    const account = bookingAccount();
    B(
      `insert into public.staff_profiles (user_id, staff_state) values ('${account.user}', 'active');
       insert into public.capability_grants (id, user_id, capability_code, granted_by_user_id, jurisdiction_id, granted_at, expires_at, revoked_at)
         values ('${uid()}', '${account.user}', 'manage_consultation_operations', '${account.user}', null, now() - interval '1 day', null, null);`,
    );
    return account;
  })();
  return p2.staff;
}
const p2AsStaff = (staff, statement) =>
  `${p2Session(staff, "aal2", {})}\n${statement}\nreset role;`;

// The P2 functions: the participants' and staff's API, and the internal ones
// no request role may execute.
const P2_API = Object.freeze([
  "consultation_join",
  "consultation_presence_tick",
  "consultation_report_absence",
  "consultation_client_start",
  "consultation_stop_waiting",
  "consultation_record_recovery_choice",
  "consultation_end_early",
  "consultation_client_end",
  "consultation_propose_end",
  "consultation_answer_end_proposal",
  "consultation_withdraw_end_proposal",
  "consultation_timing_view",
  "consultation_timing_views",
  "staff_consultation_timing",
  "staff_consultation_end_reason_note",
]);
const P2_INTERNAL = Object.freeze([
  "consultation_reference_keys_problem",
  "consultation_reference_policy",
  "consultation_party_presence",
  "consultation_reference_span",
  "consultation_attorney_busy",
  "consultation_attorney_busy_until",
  "consultation_full_start_bound",
  "consultation_full_start_limit",
  "consultation_payment_ready_at",
  "consultation_timing_create",
  "consultation_timing_create_on_ready",
  "consultation_apply_start",
  "consultation_apply_completion_at",
  "consultation_flag_review",
  "consultation_lapse_proposals",
  "consultation_end_session",
  "consultation_complete_with_record",
  "consultation_presence_touch",
  "consultation_timing_due",
  "consultation_timing_advance",
  "consultation_timing_sweep",
  "consultation_caller",
  "consultation_end_reason_valid",
  "consultation_timing_guard",
  "consultation_timing_start_check",
  "consultation_presence_span_guard",
  "consultation_end_record_guard",
  "consultation_end_proposal_guard",
]);

const p2Run = (statements) => {
  const lines = rolledBack(statements);
  return lines.map((line) =>
    line.startsWith("{") || line.startsWith("[") ? JSON.parse(line) : line,
  );
};

// The open end proposal's id as the psql variable p2_proposal (read as the
// owner; the participants hold no privilege on the relation).
const p2OpenProposal = (c) =>
  `select id as p2_proposal from public.consultation_end_proposals where consultation_id = '${c}' and status = 'open' \\gset`;

const p2Cases = (c) =>
  `select '=' || count(*) from public.reconciliation_exceptions as e where (e.canonical_type = 'consultation' and e.canonical_id = '${c}') or (e.source_type = 'consultation' and e.source_id = '${c}');`;

async function p2Checks() {
  for (const m of P2_MIGRATIONS) {
    await check(
      `${m.id} the P2 ${m.what} migration follows its predecessor, its bytes are the pinned bytes, it is registered (sequence ${m.sequence}, the Program work item and decision, a valid lifecycle) and it applies ${m.key === "engine" ? "with only the pg_cron notice (no pg_cron in this cluster)" : "without notices"}`,
      () => {
        const applied = booking.p2[m.key];
        assert.ok(applied, `${m.file} was applied`);
        assert.equal(applied.sha256, m.sha256);
        assert.equal(applied.registration.sequence, m.sequence);
        if (m.key === "engine") {
          assert.equal(applied.notices.length, 1, applied.notices.join("|"));
          assert.match(applied.notices[0], /pg_cron/);
        } else {
          assert.deepEqual(applied.notices, []);
        }
        return applied.registration;
      },
    );
  }

  p2.R = corrJurisdiction("SYN_P2_REF", {
    ...P2_KEYS,
    consultation_overrun_seconds: P2_GRACE,
  });
  p2.L = corrJurisdiction("SYN_P2_LEG", {
    consultation_overrun_seconds: P2_GRACE,
  });
  // One key alone (never booked: the P4 readers refuse it).
  p2.X = corrJurisdiction("SYN_P2_PART", {
    consultation_auto_start_seconds: 600,
    consultation_overrun_seconds: P2_GRACE,
  });
  // All five keys when booked; a later version with one key alone.
  p2.Y = corrJurisdiction("SYN_P2_LATER", {
    ...P2_KEYS,
    consultation_overrun_seconds: P2_GRACE,
  });
  p2.C = corrJurisdiction(
    "SYN_P2_COMP",
    { ...P2_KEYS, consultation_overrun_seconds: P2_GRACE },
    "before_attorney_decision",
    "at_consultation_completion",
  );

  await check(
    "P2-1a model selection: with all five keys the reference policy reads reference with the frozen values (the presence window from bookability); without them legacy; one alone policy_incomplete (and the scheduling model reads policy_incomplete, so the P4 readers refuse)",
    () => {
      const read = (j) =>
        JSON.parse(
          B(
            `select row_to_json(p)::text from public.consultation_reference_policy('${j}', now()) as p;`,
          ),
        );
      const reference = read(p2.R);
      assert.equal(reference.outcome, "reference");
      assert.equal(reference.auto_start_seconds, 600);
      assert.equal(reference.absence_report_seconds, 300);
      assert.equal(reference.client_absence_evidence_seconds, 600);
      assert.equal(reference.first_join_cutoff_seconds, 900);
      assert.equal(reference.waiting_tolerance_seconds, 120);
      assert.equal(reference.presence_window_seconds, P2_PRESENCE_WINDOW);
      assert.equal(reference.join_window_seconds, 600);
      assert.equal(reference.overrun_seconds, P2_GRACE);
      assert.equal(read(p2.L).outcome, "legacy");
      assert.equal(read(p2.X).outcome, "policy_incomplete");
      assert.equal(modelPolicy(p2.X).outcome, "policy_incomplete");
      assert.equal(modelPolicy(p2.R).outcome, "selected");
      assert.equal(modelPolicy(p2.L).outcome, "selected");
      return { reference: reference.outcome };
    },
  );

  await check(
    "P2-1b approval: the five keys together are approvable; a partial set, the report after the automatic start, the evidence after the cutoff, a zero automatic start or a text value are refused; the scheduling version without them stays approvable",
    () => {
      const approvable = (parameters) =>
        B(
          `select public.policy_parameters_approvable('scheduling', '${p2.R}', ${lit(parameters)}::jsonb);`,
        );
      const base = { ...CORR_SCHEDULING, ...P2_KEYS };
      assert.equal(approvable(base), "t");
      assert.equal(approvable(CORR_SCHEDULING), "t");
      const partial = { ...base };
      delete partial.consultation_waiting_tolerance_seconds;
      assert.equal(approvable(partial), "f");
      for (const [key, bad] of [
        ["consultation_absence_report_seconds", 601],
        ["consultation_client_absence_evidence_seconds", 901],
        ["consultation_auto_start_seconds", 0],
        ["consultation_first_join_cutoff_seconds", "900"],
      ]) {
        assert.equal(approvable({ ...base, [key]: bad }), "f", key);
      }
      return { refused: 5 };
    },
  );

  const legacyAttorney = p2Attorney(p2.L);
  const legacyBooking = p2Booking(p2.L, legacyAttorney, 1);
  const partialAttorney = p2Attorney(p2.Y);
  const partialBooking = p2Booking(p2.Y, partialAttorney, 1);
  const A = p2Attorney(p2.R);
  const b = p2Booking(p2.R, A, 1);
  // A second Booking of the same attorney (moved per scenario: the next
  // commitment) and one of the same client with another attorney.
  const next = p2Booking(p2.R, A, 2);
  const other = p2Attorney(p2.R);
  const clientNext = p2Booking(p2.R, other, 3, b.client);

  await check(
    "P2-1c the legacy model: without the keys no reference row is frozen at ready and every reader answers as the pre-P2 definitions (consultation_timing, the nominal end, the protected intervals, the Talk Now state, Available Now); the participants' timing read answers model legacy; the API join answers legacy",
    () => {
      const [ready, rows, same, view, join] = p2Run(`
        ${p2Ready(legacyBooking, 5)}
        select '=' || count(*) from public.consultation_timings where consultation_id = '${legacyBooking.consultation}';
        select '=' || (
          (select row(t.*)::text from public.consultation_timing('${legacyBooking.consultation}', now()) as t)
            = (select row(t.*)::text from legacy_p2.consultation_timing('${legacyBooking.consultation}', now()) as t)
          and public.consultation_nominal_end('${legacyBooking.consultation}') is not distinct from legacy_p2.consultation_nominal_end('${legacyBooking.consultation}')
          and (select coalesce(string_agg(row(i.*)::text, ';' order by i.protected_from, i.source_id), '') from public.scheduling_protected_intervals('${legacyAttorney.profile}', now() - interval '1 day', now() + interval '30 days', null) as i)
            = (select coalesce(string_agg(row(i.*)::text, ';' order by i.protected_from, i.source_id), '') from legacy_p2.scheduling_protected_intervals('${legacyAttorney.profile}', now() - interval '1 day', now() + interval '30 days', null) as i)
          and (select row(s.*)::text from public.talk_now_state('${legacyAttorney.profile}', '${p2.L}') as s)
            is not distinct from (select row(s.*)::text from legacy_p2.talk_now_state('${legacyAttorney.profile}', '${p2.L}') as s)
        )::text;
        ${p2AsClient(legacyBooking.client, `select '=' || model || '|' || viewer_role from public.consultation_timing_view('${legacyBooking.consultation}');`)}
        ${p2AsClient(legacyBooking.client, `select '=' || outcome from public.consultation_join('${legacyBooking.consultation}');`)}
      `);
      assert.equal(ready, "ready");
      assert.equal(rows, "0");
      assert.equal(same, "true");
      assert.equal(view, "legacy|client");
      assert.equal(join, "legacy");
      return { ready, view };
    },
  );

  await check(
    "P2-1d a partial key set: a new Request is refused (policy_unavailable, the P4 readers' refusal); a Consultation booked before the jurisdiction's version became partial stays scheduled (no row, nothing made ready) rather than taking either model",
    () => {
      const refused = corrLine(
        bookingClient(booking.area),
        p2Attorney(p2.X),
        p2.X,
        "scheduled",
        { slot: dayInSlot(24 * 60) },
      );
      assert.equal(refused, "not_available||policy_unavailable");
      const [ready, rows] = p2Run(`
        insert into public.policy_versions (id, policy_type_code, jurisdiction_id, regulatory_mode_id, version_label, parameters, status, effective_from, development_only)
          values (gen_random_uuid(), 'scheduling', '${p2.Y}', null, 'synthetic-p2-partial', ${lit({ ...CORR_SCHEDULING, consultation_auto_start_seconds: 600, consultation_overrun_seconds: P2_GRACE })}::jsonb, 'draft', now(), true);
        ${p2Ready(partialBooking, 5)}
        select '=' || count(*) from public.consultation_timings where consultation_id = '${partialBooking.consultation}';`);
      assert.equal(ready, "scheduled");
      assert.equal(rows, "0");
      return { ready };
    },
  );

  await check(
    "P2-1e the reference model: the row is frozen at ready (S, the availability end, R = B - L, the frozen keys and window) and a later scheduling version leaves every stored value unchanged; the integrity guard refuses an R increase, a second set and a delete for the owner",
    () => {
      const [ready, frozen, later, raise, again, removal] = p2Run(`
        ${p2Ready(b, 5, p2Move(next, 120))}
        select '=' || json_build_object('auto', auto_start_seconds, 'report', absence_report_seconds, 'evidence', client_absence_evidence_seconds, 'cutoff', first_join_cutoff_seconds, 'tolerance', waiting_tolerance_seconds, 'window', presence_window_seconds, 'join', join_window_seconds, 'grace', room_closing_grace_seconds, 'duration', duration_seconds, 'S', extract(epoch from scheduled_start_at - (select s from p2_s))::float8, 'R', extract(epoch from latest_full_start_at - (select s from p2_s))::float8, 'available_after_R', availability_end_at > latest_full_start_at + interval '30 minutes', 'version', scheduling_policy_version_id)::text from public.consultation_timings where consultation_id = '${b.consultation}';
        insert into public.policy_versions (id, policy_type_code, jurisdiction_id, regulatory_mode_id, version_label, parameters, status, effective_from, development_only)
          values (gen_random_uuid(), 'scheduling', '${p2.R}', null, 'synthetic-p2-later', ${lit({ ...CORR_SCHEDULING, ...P2_KEYS, consultation_auto_start_seconds: 300, consultation_absence_report_seconds: 60, consultation_overrun_seconds: 0 })}::jsonb, 'draft', now(), true);
        select '=' || json_build_object('auto', auto_start_seconds, 'report', absence_report_seconds, 'grace', room_closing_grace_seconds, 'version', scheduling_policy_version_id)::text from public.consultation_timings where consultation_id = '${b.consultation}';
        savepoint g1;
        do $g$ begin update public.consultation_timings set latest_full_start_at = latest_full_start_at + interval '1 second' where consultation_id = '${b.consultation}'; raise exception 'no refusal'; exception when sqlstate '55000' then raise notice 'refused'; end $g$;
        select '=refused';
        do $g$ begin update public.consultation_timings set paid_start_at = scheduled_start_at, start_kind = 'on_time', fixed_end_at = scheduled_start_at + interval '30 minutes', first_join_cutoff_at = scheduled_start_at + interval '15 minutes' where consultation_id = '${b.consultation}'; update public.consultation_timings set paid_start_at = scheduled_start_at + interval '1 second' where consultation_id = '${b.consultation}'; raise exception 'no refusal'; exception when sqlstate '55000' then raise notice 'refused'; end $g$;
        select '=refused';
        do $g$ begin delete from public.consultation_timings where consultation_id = '${b.consultation}'; raise exception 'no refusal'; exception when sqlstate '55000' then raise notice 'refused'; end $g$;
        select '=refused';`);
      assert.equal(ready, "ready");
      assert.equal(frozen.auto, 600);
      assert.equal(frozen.report, 300);
      assert.equal(frozen.evidence, 600);
      assert.equal(frozen.cutoff, 900);
      assert.equal(frozen.tolerance, 120);
      assert.equal(frozen.window, P2_PRESENCE_WINDOW);
      assert.equal(frozen.join, 600);
      assert.equal(frozen.grace, P2_GRACE);
      assert.equal(frozen.duration, 1800);
      assert.equal(frozen.S, 0);
      // B = the attorney's next Booking (S + 120 min, the availability running
      // on): R = B - L.
      assert.equal(frozen.R, 5400);
      assert.equal(frozen.available_after_R, true);
      assert.deepEqual(later, {
        auto: 600,
        report: 300,
        grace: P2_GRACE,
        version: frozen.version,
      });
      assert.deepEqual([raise, again, removal], ["refused", "refused", "refused"]);
      return { frozen: true };
    },
  );

  await check(
    "P2-2a scheduled starts: the attorney joined at S - 5 min starts the paid time at S exactly even when advanced at S + 7 s (on_time; E = S + L, the cutoff S + 900); the client connected at P is the first join at P; a second advance changes nothing",
    () => {
      const [, first, again, facts] = p2Run(`
        ${p2Ready(b, 5)}
        ${p2Span(b.consultation, "attorney", -300, 7)}
        ${p2Span(b.consultation, "client", -60, 7)}
        ${p2Advance(b.consultation, 7)}
        ${p2Advance(b.consultation, 8)}
        ${p2Facts(b.consultation)}`);
      assert.equal(first, "advanced");
      assert.equal(again, "unchanged");
      assert.equal(facts.state, "live");
      assert.equal(facts.P, 0);
      assert.equal(facts.started, 0);
      assert.equal(facts.kind, "on_time");
      assert.equal(facts.E, 1800);
      assert.equal(facts.cutoff, 900);
      assert.equal(facts.first_join, 0);
      return facts;
    },
  );

  await check(
    "P2-2b an arrival at S + 3:00 starts at the arrival (auto_late); an arrival at exactly S + AUTO starts nothing (the boundary is exclusive) and the observation at S + AUTO is present_not_started",
    () => {
      const [, , late] = p2Run(`
        ${p2Ready(b, 5)}
        ${p2Span(b.consultation, "attorney", 180, 200)}
        ${p2Advance(b.consultation, 200)}
        ${p2Facts(b.consultation)}`);
      assert.equal(late.P, 180);
      assert.equal(late.kind, "auto_late");
      assert.equal(late.E, 1980);
      const [, , boundary] = p2Run(`
        ${p2Ready(b, 5)}
        ${p2Span(b.consultation, "attorney", 600, 610)}
        ${p2Advance(b.consultation, 610)}
        ${p2Facts(b.consultation)}`);
      assert.equal(boundary.state, "ready");
      assert.equal(boundary.P, null);
      assert.equal(boundary.observation, "present_not_started");
      assert.equal(boundary.observed, 600);
      return { late: late.P, boundary: boundary.observation };
    },
  );

  await check(
    "P2-2c R from the attorney's next Booking (its start less the duration): an arrival exactly at R starts (now <= R inclusive), one second later ends the opportunity no_full_fit at R; the lowering is audited with its basis",
    () => {
      const [, , atR] = p2Run(`
        ${p2Ready(b, 5)}
        ${p2Move(next, 33)}
        ${p2Span(b.consultation, "attorney", 180, 190)}
        ${p2Advance(b.consultation, 190)}
        ${p2Facts(b.consultation)}`);
      assert.equal(atR.R, 180);
      assert.equal(atR.P, 180);
      assert.equal(atR.kind, "auto_late");
      const [, , after, lowered] = p2Run(`
        ${p2Ready(b, 5)}
        ${p2Move(next, 33)}
        ${p2Span(b.consultation, "attorney", 181, 190)}
        ${p2Advance(b.consultation, 240)}
        ${p2Facts(b.consultation)}
        select '=' || string_agg(reason_code, ',') from public.audit_events where resource_id = '${b.consultation}' and action_code = 'consultation.full_start_lowered';`);
      assert.equal(after.P, null);
      assert.equal(after.opportunity, "no_full_fit");
      assert.equal(after.opportunity_at, 180);
      assert.equal(lowered, "attorney_commitment");
      return { R: atR.R, opportunity: after.opportunity };
    },
  );

  await check(
    "P2-4a B: the client's next confirmed Booking with another attorney bounds R (basis client_booking); R only decreases (the next advance after the other Booking moved later keeps it)",
    () => {
      const [, , facts, basis] = p2Run(`
        ${p2Ready(b, 5)}
        ${p2Move(clientNext, 35)}
        ${p2Advance(b.consultation, 1)}
        ${p2Facts(b.consultation)}
        select '=' || string_agg(reason_code, ',') from public.audit_events where resource_id = '${b.consultation}' and action_code = 'consultation.full_start_lowered';`);
      assert.equal(facts.R, 300);
      assert.equal(basis, "client_booking");
      const [, , , kept] = p2Run(`
        ${p2Ready(b, 5)}
        ${p2Move(clientNext, 35)}
        ${p2Advance(b.consultation, 1)}
        ${p2Move(clientNext, 120)}
        ${p2Advance(b.consultation, 2)}
        ${p2Facts(b.consultation)}`);
      assert.equal(kept.R, 300);
      return { R: facts.R, basis };
    },
  );

  await check(
    "P2-2d the client's absence report: refused before S + REP, recorded once after it while the attorney is absent, and superseded by the later automatic start",
    () => {
      const [, early] = p2Run(`
        ${p2Ready(b, -2)}
        ${p2AsClient(b.client, `select '=' || public.consultation_report_absence('${b.consultation}');`)}`);
      assert.equal(early, "too_early");
      const [, recorded, again, , facts] = p2Run(`
        ${p2Ready(b, -6)}
        ${p2AsClient(b.client, `select '=' || public.consultation_report_absence('${b.consultation}');`)}
        ${p2AsClient(b.client, `select '=' || public.consultation_report_absence('${b.consultation}');`)}
        ${p2SpanNow(b.consultation, "attorney", 5)}
        ${p2AdvanceNow(b.consultation)}
        ${p2Facts(b.consultation)}`);
      assert.equal(recorded, "recorded");
      assert.equal(again, "already_recorded");
      assert.equal(facts.state, "live");
      assert.equal(facts.kind, "auto_late");
      assert.ok(facts.reported >= 300, String(facts.reported));
      assert.equal(facts.superseded, true);
      return { recorded, superseded: facts.superseded };
    },
  );

  await check(
    "P2-3 the client's start: refused before S + AUTO (the attorney absent) and without the attorney connected; accepted after it with the attorney connected (P = the call, E = P + L, client_late_start); after R it answers no_full_fit and ends the opportunity",
    () => {
      const [, early] = p2Run(`
        ${p2Ready(b, -5)}
        ${p2AsClient(b.client, `select '=' || outcome from public.consultation_client_start('${b.consultation}');`)}`);
      assert.equal(early, "too_early");
      const [, absent] = p2Run(`
        ${p2Ready(b, -11)}
        ${p2AsClient(b.client, `select '=' || outcome from public.consultation_client_start('${b.consultation}');`)}`);
      assert.equal(absent, "attorney_not_present");
      const [, started, facts] = p2Run(`
        ${p2Ready(b, -11)}
        ${p2SpanNow(b.consultation, "attorney", 30)}
        ${p2SpanNow(b.consultation, "client", 30)}
        ${p2AsClient(b.client, `select '=' || outcome from public.consultation_client_start('${b.consultation}');`)}
        ${p2Facts(b.consultation)}`);
      assert.equal(started, "started");
      assert.equal(facts.kind, "client_late_start");
      assert.ok(facts.P > 600, String(facts.P));
      assert.equal(Math.round(facts.E - facts.P), 1800);
      const [, late, ended] = p2Run(`
        ${p2Ready(b, -11)}
        ${p2Move(next, 35)}
        ${p2SpanNow(b.consultation, "attorney", 30)}
        ${p2AsClient(b.client, `select '=' || outcome from public.consultation_client_start('${b.consultation}');`)}
        ${p2Facts(b.consultation)}`);
      assert.equal(late, "no_full_fit");
      assert.equal(ended.opportunity, "no_full_fit");
      return { started, late };
    },
  );

  await check(
    "P2-4b waiting protection: while the waiting client's span is fresh the attorney's time [S + L, ...) is protected (scheduling_slot_problem answers consultation_conflict); once the span is older than the presence window and the tolerance it is not",
    () => {
      const slot = `(select s from p2_s) + interval '30 minutes'`;
      const problem = `select '=' || coalesce(public.scheduling_slot_problem('${A.profile}', ${slot}, ${slot} + interval '30 minutes', '${p2.R}'), 'ok');`;
      const [, fresh] = p2Run(`
        ${p2Ready(b, -2)}
        ${p2SpanNow(b.consultation, "client", 60)}
        ${problem}`);
      assert.equal(fresh, "consultation_conflict");
      const [, stale] = p2Run(`
        ${p2Ready(b, -2)}
        ${p2SpanNow(b.consultation, "client", 1200, P2_PRESENCE_WINDOW + 120 + 5)}
        ${problem}`);
      assert.equal(stale, "ok");
      return { fresh, stale };
    },
  );

  await check(
    "P2-5a the opportunity end and the case: no start opens one start_not_made case at greatest(S + AUTO, R), once across five advances and two sweeps; the participants read flagged_for_review only; the case is a consultation_timing_review in the operations family",
    () => {
      const [, a1, a2, a3, a4, a5, , facts, cases, family, view] = p2Run(`
        ${p2Ready(b, 5)}
        ${p2Move(next, 35)}
        ${p2Advance(b.consultation, 299)}
        ${p2Advance(b.consultation, 300)}
        ${p2Advance(b.consultation, 600)}
        ${p2Advance(b.consultation, 601)}
        ${p2Advance(b.consultation, 900)}
        select public.consultation_timing_sweep(); select public.consultation_timing_sweep();
        select '=done';
        ${p2Facts(b.consultation)}
        ${p2Cases(b.consultation)}
        select '=' || e.exception_type || '|' || public.exception_family(e.exception_type) from public.reconciliation_exceptions as e join public.consultation_timings as t on t.review_exception_id = e.id where t.consultation_id = '${b.consultation}';
        ${p2AsClient(b.client, `select '=' || json_build_object('flagged', flagged_for_review, 'opportunity', opportunity_end_reason)::text from public.consultation_timing_view('${b.consultation}');`)}`);
      assert.deepEqual(
        [a1, a2, a3, a4, a5],
        ["advanced", "unchanged", "advanced", "unchanged", "unchanged"],
      );
      assert.equal(facts.opportunity, "no_full_fit");
      assert.equal(facts.opportunity_at, 300);
      assert.equal(facts.rule, "start_not_made");
      assert.equal(facts.flagged, 600);
      assert.equal(cases, "1");
      assert.equal(family, "consultation_timing_review|operations");
      assert.deepEqual(view, { flagged: true, opportunity: "no_full_fit" });
      return { flagged: facts.flagged, family };
    },
  );

  await check(
    "P2-5b stop waiting is refused before S + AUTO and opens the case at once; the recovery choice is recorded once (a refund review request opens one medium refund_review_request exception, nothing else moves); a second choice answers already_recorded; decision_open_review stays idempotent",
    () => {
      const [, early, , stopped, facts, choice, again, refund, payment] = p2Run(`
        ${p2Ready(b, -1)}
        ${p2AsClient(b.client, `select '=' || public.consultation_stop_waiting('${b.consultation}');`)}
        rollback; begin;
        ${p2Ready(b, -11)}
        ${p2AsClient(b.client, `select '=' || public.consultation_stop_waiting('${b.consultation}');`)}
        ${p2Facts(b.consultation)}
        ${p2AsClient(b.client, `select '=' || public.consultation_record_recovery_choice('${b.consultation}', 'refund_review');`)}
        ${p2AsClient(b.client, `select '=' || public.consultation_record_recovery_choice('${b.consultation}', 'new_time');`)}
        select '=' || count(*) || '|' || string_agg(e.severity, ',') from public.reconciliation_exceptions as e where e.exception_type = 'refund_review_request' and e.status = 'open' and e.canonical_id = (select id from public.payment_transactions where consultation_request_id = '${b.id}' order by created_at desc limit 1);
        select '=' || state from public.payment_transactions where consultation_request_id = '${b.id}' order by created_at desc limit 1;`);
      assert.equal(early, "too_early");
      assert.equal(stopped, "stopped");
      assert.equal(facts.opportunity, "client_stopped_waiting");
      assert.equal(facts.rule, "start_not_made");
      assert.equal(choice, "recorded");
      assert.equal(again, "already_recorded");
      assert.equal(refund, "1|medium");
      assert.equal(payment, "captured");
      return { stopped, refund };
    },
  );

  await check(
    "P2-6 the first join: an absent client's absence is recorded at P + CEV and the first_join_missed case opens at P + JOIN; afterwards the client's media access answers join_closed while the attorney is granted",
    () => {
      const [, , facts, client, attorney] = p2Run(`
        ${p2Ready(b, -20)}
        ${p2Span(b.consultation, "attorney", -60, 5)}
        ${p2AdvanceNow(b.consultation)}
        ${p2Facts(b.consultation)}
        set session_replication_role = replica;
        update public.media_rooms set state = 'open' where consultation_id = '${b.consultation}';
        set session_replication_role = origin;
        ${p2AsClient(b.client, `select '=' || outcome from public.consultation_media_access('${b.consultation}');`)}
        ${p2AsAttorney(A, `select '=' || outcome from public.consultation_media_access('${b.consultation}');`)}`);
      assert.equal(facts.P, 0);
      assert.equal(facts.absence, 600);
      assert.equal(facts.rule, "first_join_missed");
      assert.equal(facts.flagged, 900);
      assert.equal(client, "join_closed");
      assert.equal(attorney, "granted");
      return { absence: facts.absence, client, attorney };
    },
  );

  await check(
    "P2-8a at E with the client joined: completed/normal at E (End record system/fixed_end), the Booking completed, the room's deletion scheduled at E + g; without a first join: still live, the session over at E, the room closing and the attorney no longer busy",
    () => {
      const [, , facts, record, bookingState, roomDelete] = p2Run(`
        ${p2Ready(b, 5)}
        ${p2Span(b.consultation, "attorney", -60, 10)}
        ${p2Span(b.consultation, "client", -60, 10)}
        ${p2Advance(b.consultation, 1800)}
        ${p2Facts(b.consultation)}
        select '=' || ended_by || '|' || mode || '|' || before_first_join || '|' || used_seconds || '|' || remaining_seconds from public.consultation_end_records where consultation_id = '${b.consultation}';
        select '=' || status from public.bookings where consultation_id = '${b.consultation}';
        select '=' || extract(epoch from j.available_at - (select s from p2_s))::float8 from public.operational_jobs as j join public.media_rooms as m on m.id = j.subject_id where m.consultation_id = '${b.consultation}' and j.job_type = 'media.room_delete' order by j.created_at desc limit 1;`);
      assert.equal(facts.state, "completed");
      assert.equal(facts.outcome, "normal");
      assert.equal(facts.ended, 1800);
      assert.equal(record, "system|fixed_end|false|1800|0");
      assert.equal(bookingState, "completed");
      assert.equal(Number(roomDelete), 1800 + P2_GRACE);
      const [, , noJoin, room, busy] = p2Run(`
        ${p2Ready(b, 5)}
        ${p2Span(b.consultation, "attorney", -60, 10)}
        ${p2Advance(b.consultation, 1800)}
        ${p2Facts(b.consultation)}
        select '=' || state from public.media_rooms where consultation_id = '${b.consultation}';
        select '=' || public.consultation_attorney_busy('${A.profile}', null, ${p2At(1800 + P2_GRACE + 1)});`);
      assert.equal(noJoin.state, "live");
      assert.equal(noJoin.session, 1800);
      assert.equal(noJoin.session_reason, "fixed_end");
      assert.equal(noJoin.rule, "first_join_missed");
      assert.equal(room, "closing");
      assert.equal(busy, "false");
      return { completed: facts.ended, session: noJoin.session };
    },
  );

  await check(
    "P2-8b the attorney's early end: a reason is required (the one-argument form answers reason_required; other needs a note; a note with another code is invalid); the note is absent from every audit snapshot, the participants' read and the staff read, and the audited staff note read returns it",
    () => {
      const staff = p2Staff();
      const [, , oneArg, noNote, badNote, ended, facts, audits, view, staffRead, note, viewed] =
        p2Run(`
        ${p2Ready(b, -3)}
        ${p2SpanNow(b.consultation, "attorney", 400)}
        ${p2SpanNow(b.consultation, "client", 400)}
        ${p2AdvanceNow(b.consultation)}
        ${p2AsAttorney(A, `select '=' || outcome from public.consultation_end_early('${b.consultation}');`)}
        ${p2AsAttorney(A, `select '=' || outcome from public.consultation_end_early('${b.consultation}', 'other', null);`)}
        ${p2AsAttorney(A, `select '=' || outcome from public.consultation_end_early('${b.consultation}', 'answered', 'synthetic note');`)}
        ${p2AsAttorney(A, `select '=' || outcome from public.consultation_end_early('${b.consultation}', 'other', 'synthetic private note');`)}
        ${p2Facts(b.consultation)}
        select '=' || count(*) from public.audit_events where resource_id = '${b.consultation}' and (coalesce(before_snapshot::text, '') || coalesce(after_snapshot::text, '')) like '%synthetic private note%';
        ${p2AsAttorney(A, `select '=' || json_build_object('reason', reason_code, 'by', ended_by, 'row', row_to_json(v)::text like '%synthetic private note%')::text from public.consultation_timing_view('${b.consultation}') as v;`)}
        ${p2AsStaff(staff, `select '=' || (timing::text like '%synthetic private note%')::text || '|' || (timing -> 'end_record' ->> 'reason_note_present') from public.staff_consultation_timing('${b.consultation}');`)}
        ${p2AsStaff(staff, `select '=' || reason_note from public.staff_consultation_end_reason_note('${b.consultation}');`)}
        select '=' || count(*) from public.audit_events where resource_id = '${b.consultation}' and action_code = 'consultation.end_reason_viewed';`);
      assert.equal(oneArg, "reason_required");
      assert.equal(noNote, "invalid");
      assert.equal(badNote, "invalid");
      assert.equal(ended, "completed");
      assert.equal(facts.state, "completed");
      assert.equal(facts.outcome, "early_by_agreement");
      assert.equal(audits, "0");
      assert.deepEqual(view, { reason: "other", by: "attorney", row: false });
      assert.equal(staffRead, "false|true");
      assert.equal(note, "synthetic private note");
      assert.equal(viewed, "1");
      return { ended, viewed };
    },
  );

  await check(
    "P2-8c the client's End needs the confirmation (no capture: completed early_by_agreement, End record client/unilateral) and also notifies the attorney of the recorded outcome; ending by agreement: one open proposal, the proposer cannot answer their own, decline, withdraw, accept (End record both/agreed), and an open proposal lapses at E",
    () => {
      const [, , unconfirmed, confirmed, record, notices] = p2Run(`
        ${p2Ready(b, -3)}
        ${p2SpanNow(b.consultation, "attorney", 400)}
        ${p2SpanNow(b.consultation, "client", 400)}
        ${p2AdvanceNow(b.consultation)}
        ${p2AsClient(b.client, `select '=' || outcome from public.consultation_client_end('${b.consultation}', false);`)}
        ${p2AsClient(b.client, `select '=' || outcome from public.consultation_client_end('${b.consultation}', true);`)}
        select '=' || ended_by || '|' || mode from public.consultation_end_records where consultation_id = '${b.consultation}';
        select '=' || count(*) from public.notifications where source_event_id = '${b.consultation}' and notification_type = 'consultation_outcome_recorded' and channel = 'in_app';`);
      assert.equal(unconfirmed, "confirmation_required");
      assert.equal(confirmed, "completed");
      assert.equal(record, "client|unilateral");
      assert.equal(notices, "2");
      const proposals = p2Run(`
        ${p2Ready(b, -3)}
        ${p2SpanNow(b.consultation, "attorney", 400)}
        ${p2SpanNow(b.consultation, "client", 400)}
        ${p2AdvanceNow(b.consultation)}
        ${p2AsClient(b.client, `select '=' || outcome || '|' || proposal_id from public.consultation_propose_end('${b.consultation}', null, null);`)}
        ${p2AsAttorney(A, `select '=' || outcome from public.consultation_propose_end('${b.consultation}', 'answered', null);`)}
        ${p2OpenProposal(b.consultation)}
        ${p2AsClient(b.client, `select '=' || public.consultation_answer_end_proposal(:'p2_proposal', true);`)}
        ${p2OpenProposal(b.consultation)}
        ${p2AsAttorney(A, `select '=' || public.consultation_answer_end_proposal(:'p2_proposal', false);`)}
        ${p2AsAttorney(A, `select '=' || outcome from public.consultation_propose_end('${b.consultation}', 'asked', null);`)}
        ${p2OpenProposal(b.consultation)}
        ${p2AsAttorney(A, `select '=' || public.consultation_withdraw_end_proposal(:'p2_proposal');`)}
        ${p2AsAttorney(A, `select '=' || outcome from public.consultation_propose_end('${b.consultation}', 'technical', null);`)}
        ${p2OpenProposal(b.consultation)}
        ${p2AsClient(b.client, `select '=' || public.consultation_answer_end_proposal(:'p2_proposal', true);`)}
        select '=' || ended_by || '|' || mode || '|' || reason_code from public.consultation_end_records where consultation_id = '${b.consultation}';
        select '=' || string_agg(status, ',' order by proposed_at, created_at) from public.consultation_end_proposals where consultation_id = '${b.consultation}';`);
      const [, , proposed, already, own, declined, again, withdrawn, third, accepted, agreed, statuses] =
        proposals;
      assert.match(proposed, /^proposed\|/);
      assert.match(already, /^already_proposed/);
      assert.equal(own, "not_found");
      assert.equal(declined, "declined");
      assert.equal(again, "proposed");
      assert.equal(withdrawn, "withdrawn");
      assert.equal(third, "proposed");
      assert.equal(accepted, "accepted");
      assert.equal(agreed, "both|agreed|technical");
      assert.equal(statuses, "declined,withdrawn,accepted");
      const [, , , lapsed] = p2Run(`
        ${p2Ready(b, 5)}
        ${p2Span(b.consultation, "attorney", -60, 10)}
        ${p2Span(b.consultation, "client", -60, 10)}
        ${p2Advance(b.consultation, 10)}
        insert into public.consultation_end_proposals (consultation_id, proposed_by, proposed_at, status) values ('${b.consultation}', 'client', ${p2At(20)}, 'open');
        ${p2Advance(b.consultation, 1800)}
        select '=' || string_agg(status, ',') from public.consultation_end_proposals where consultation_id = '${b.consultation}';`);
      assert.equal(lapsed, "lapsed");
      return { confirmed, accepted, lapsed };
    },
  );

  await check(
    "P2-8d CS 14 consultation_end: before E still early; at or after E it completes at E (End record system/fixed_end, the attorney's declaration)",
    () => {
      const [, , early] = p2Run(`
        ${p2Ready(b, -3)}
        ${p2SpanNow(b.consultation, "attorney", 400)}
        ${p2SpanNow(b.consultation, "client", 400)}
        ${p2AdvanceNow(b.consultation)}
        ${p2AsAttorney(A, `select '=' || outcome from public.consultation_end('${b.consultation}');`)}`);
      assert.equal(early, "early");
      const [, ended, facts, record] = p2Run(`
        ${p2Ready(b, -32)}
        ${p2Span(b.consultation, "attorney", -60, 10)}
        ${p2Span(b.consultation, "client", -60, 10)}
        ${p2AsAttorney(A, `select '=' || outcome from public.consultation_end('${b.consultation}');`)}
        ${p2Facts(b.consultation)}
        select '=' || ended_by || '|' || mode from public.consultation_end_records where consultation_id = '${b.consultation}';`);
      assert.equal(ended, "completed");
      assert.equal(facts.state, "completed");
      assert.equal(facts.ended, 1800);
      assert.equal(record, "system|fixed_end");
      return { early, ended };
    },
  );

  // Talk Now (TN-S1): one accepted Talk Now per attorney (its row frozen at
  // ready); every scenario runs on it in its own rolled-back transaction.
  const TA = p2Attorney(p2.R);
  const t = p2TalkNow(TA, p2.R);
  // An attorney with a confirmed Booking about 38 minutes ahead: their Talk
  // Now's ready-by bound is that start less the duration.
  const TB = p2Attorney(p2.R);
  const tbBooking = (() => {
    const r = corrRequest(TB, p2.R, "scheduled", { slot: corrSlot(38) });
    corrAuthorize(r);
    const accepted = corrAccept(r);
    assert.equal(accepted.outcome, "accepted", accepted.line);
    return { ...r, consultation: accepted.consultation };
  })();
  const tb = p2TalkNow(TB, p2.R);

  await check(
    "P2-7a Talk Now: the reference row is frozen at acceptance (verification = acceptance + 600 s, no ready-by without a later commitment); no consultation_ready notice; J0 = the later of the capture and the room's opening; G = J0 + 120, AD = J0 + 600; consultation_joinable once to both",
    () => {
      const [frozen, ready, joinable, , again, facts, notices] = p2Run(`
        ${p2TalkBase(t)}
        ${p2Facts(t.consultation)}
        select '=' || count(*) from public.notifications where source_event_id = '${t.consultation}' and notification_type = 'consultation_ready';
        ${p2RoomOpened(t.consultation, 30)}
        select '=' || extract(epoch from greatest(pt.captured_at, (select s from p2_s) + interval '30 seconds') - (select s from p2_s))::float8 from public.payment_transactions as pt where pt.consultation_request_id = '${t.id}' and pt.state = 'captured';
        ${p2Advance(t.consultation, 31)}
        ${p2Advance(t.consultation, 32)}
        ${p2Facts(t.consultation)}
        select '=' || count(*) from public.notifications where source_event_id = '${t.consultation}' and notification_type = 'consultation_joinable' and channel = 'in_app';`);
      assert.equal(frozen.state, "ready");
      assert.equal(frozen.verification, 600);
      assert.equal(frozen.ready_by, null);
      assert.equal(ready, "0");
      assert.equal(again, "unchanged");
      assert.equal(facts.joinable, Number(joinable));
      assert.equal(facts.grace - facts.joinable, 120);
      assert.equal(facts.arrival - facts.joinable, 600);
      assert.equal(notices, "2");
      return { joinable: facts.joinable };
    },
  );

  await check(
    "P2-7b the three readiness rules: LA-1a (the client connected at readiness: P = readiness, cutoff = readiness + 600); LA-2a (P = G when the client stays absent, P = the client's join when they connect at G - 1 s); LA-3b (OP = readiness + 120 after G, P = OP when absent); consultation_started only for an absent client",
    () => {
      const scenario = (spans, advanceAt) =>
        p2Run(`
          ${p2TalkBase(t)}
          ${p2RoomOpened(t.consultation, 30)}
          ${p2Advance(t.consultation, 31)}
          ${spans}
          ${p2Advance(t.consultation, advanceAt)}
          ${p2Facts(t.consultation)}
          select '=' || count(*) from public.notifications where source_event_id = '${t.consultation}' and notification_type = 'consultation_started' and channel = 'in_app';`).slice(
          -2,
        );
      const j0 = Number(
        p2Run(`
          ${p2TalkBase(t)}
          ${p2RoomOpened(t.consultation, 30)}
          ${p2Advance(t.consultation, 31)}
          ${p2Facts(t.consultation)}`)[1].joinable,
      );
      const [la1, la1Started] = scenario(
        `${p2Span(t.consultation, "client", j0 + 5, j0 + 40)}${p2Span(t.consultation, "attorney", j0 + 10, j0 + 40)}`,
        j0 + 40,
      );
      assert.equal(la1.kind, "talk_now_readiness");
      assert.equal(la1.P, j0 + 10);
      assert.equal(la1.cutoff, j0 + 10 + 600);
      assert.equal(la1Started, "0");
      const [la2, la2Started] = scenario(
        p2Span(t.consultation, "attorney", j0 + 10, j0 + 200),
        j0 + 200,
      );
      assert.equal(la2.kind, "talk_now_wait_end");
      assert.equal(la2.P, j0 + 120);
      assert.equal(la2.wait, "grace");
      assert.equal(la2Started, "1");
      const [la2b] = scenario(
        `${p2Span(t.consultation, "attorney", j0 + 10, j0 + 200)}${p2Span(t.consultation, "client", j0 + 119, j0 + 200)}`,
        j0 + 200,
      );
      assert.equal(la2b.kind, "talk_now_client_join");
      assert.equal(la2b.P, j0 + 119);
      const [la3] = scenario(
        p2Span(t.consultation, "attorney", j0 + 300, j0 + 500),
        j0 + 500,
      );
      assert.equal(la3.wait, "second");
      assert.equal(la3.second, j0 + 420);
      assert.equal(la3.P, j0 + 420);
      assert.equal(la3.kind, "talk_now_wait_end");
      return { j0, la1: la1.P, la2: la2.P, la3: la3.P };
    },
  );

  await check(
    "P2-7c ready-by: a later commitment caps the verification and AD at ready-by; OP = ready-by when shorter than readiness + 120, and readiness at ready-by starts at once (P = readiness); P <= ready-by",
    () => {
      const [frozen] = p2Run(`${p2TalkBase(tb)}${p2Facts(tb.consultation)}`);
      const readyBy = frozen.ready_by;
      assert.ok(readyBy !== null && readyBy < 600, String(readyBy));
      assert.equal(frozen.verification, readyBy);
      const opened = 30;
      const [, capped] = p2Run(`
        ${p2TalkBase(tb)}
        ${p2RoomOpened(tb.consultation, opened)}
        ${p2Advance(tb.consultation, opened + 1)}
        ${p2Facts(tb.consultation)}`);
      assert.equal(capped.arrival, readyBy);
      const j0 = capped.joinable;
      const arrival = Math.ceil(readyBy - 60);
      const [, , short] = p2Run(`
        ${p2TalkBase(tb)}
        ${p2RoomOpened(tb.consultation, opened)}
        ${p2Advance(tb.consultation, opened + 1)}
        ${p2Span(tb.consultation, "attorney", arrival, arrival + 5)}
        ${p2Advance(tb.consultation, readyBy + 5)}
        ${p2Facts(tb.consultation)}`);
      assert.ok(arrival > j0 + 120, `${arrival} after G`);
      assert.equal(short.second, readyBy);
      assert.equal(short.P, readyBy);
      const [, , atReadyBy] = p2Run(`
        ${p2TalkBase(tb)}
        ${p2RoomOpened(tb.consultation, opened)}
        ${p2Advance(tb.consultation, opened + 1)}
        insert into public.consultation_presence_spans (consultation_id, party, first_seen_at, last_seen_at) select '${tb.consultation}', 'attorney', ready_by_at, ready_by_at + interval '5 seconds' from public.consultation_timings where consultation_id = '${tb.consultation}';
        ${p2Advance(tb.consultation, readyBy + 6)}
        ${p2Facts(tb.consultation)}`);
      assert.equal(atReadyBy.readiness, readyBy);
      assert.equal(atReadyBy.P, readyBy);
      assert.equal(atReadyBy.kind, "talk_now_readiness");
      return { readyBy, j0 };
    },
  );

  await check(
    "P2-7d no J0 by the verification deadline ends the opportunity (verification_timeout) with the talk_now_not_ready case; AD without readiness ends it arrival_deadline with the case",
    () => {
      const [, timeout] = p2Run(`
        ${p2TalkBase(t)}
        ${p2Advance(t.consultation, 600)}
        ${p2Facts(t.consultation)}`);
      assert.equal(timeout.opportunity, "verification_timeout");
      assert.equal(timeout.opportunity_at, 600);
      assert.equal(timeout.rule, "talk_now_not_ready");
      const [, , ad] = p2Run(`
        ${p2TalkBase(t)}
        ${p2RoomOpened(t.consultation, 30)}
        ${p2Advance(t.consultation, 31)}
        ${p2Advance(t.consultation, 1300)}
        ${p2Facts(t.consultation)}`);
      assert.equal(ad.opportunity, "arrival_deadline");
      assert.equal(ad.opportunity_at, ad.arrival);
      assert.equal(ad.rule, "talk_now_not_ready");
      return { timeout: timeout.opportunity, ad: ad.opportunity };
    },
  );

  await check(
    "P2-7e the client cannot cancel a reference Talk Now while joining (talk_now_joining); the attorney's cancel still works",
    () => {
      const [client] = p2Run(`
        ${p2AsClient(t.client, `select '=' || outcome from public.consultation_cancel('${t.consultation}');`)}`);
      assert.equal(client, "talk_now_joining");
      const [attorney] = p2Run(`
        ${p2AsAttorney(TA, `select '=' || outcome from public.consultation_cancel('${t.consultation}');`)}`);
      assert.equal(attorney, "cancelled");
      return { client, attorney };
    },
  );

  await check(
    "P2-12a security: each P2 API command answers not_found for another person's Consultation, an unknown id and a malformed id, and an attorney at aal1 gets not_found; the P2 relations carry no API privilege and a direct select as authenticated fails",
    () => {
      const stranger = bookingClient(booking.area);
      const commands = [
        (id) => `select '=' || outcome from public.consultation_join(${id})`,
        (id) =>
          `select '=' || outcome from public.consultation_presence_tick(${id})`,
        (id) => `select '=' || public.consultation_report_absence(${id})`,
        (id) =>
          `select '=' || outcome from public.consultation_client_start(${id})`,
        (id) => `select '=' || public.consultation_stop_waiting(${id})`,
        (id) =>
          `select '=' || public.consultation_record_recovery_choice(${id}, 'rebook')`,
        (id) =>
          `select '=' || outcome from public.consultation_end_early(${id}, 'answered', null)`,
        (id) =>
          `select '=' || outcome from public.consultation_client_end(${id}, true)`,
        (id) =>
          `select '=' || outcome from public.consultation_propose_end(${id}, null, null)`,
        (id) =>
          `select '=' || coalesce((select model from public.consultation_timing_view(${id})), 'not_found')`,
      ];
      const answers = new Set();
      for (const command of commands) {
        for (const id of [`'${b.consultation}'`, `'${uid()}'`]) {
          const [answer] = p2Run(
            p2AsClient(stranger, `${command(id)};`),
          );
          answers.add(answer);
          assert.equal(answer, "not_found", command(id));
        }
        const malformed = as(
          "authenticated",
          stranger.auth,
          `${command("'not-a-uuid'")};`,
          { db: BOOKING_DB },
        );
        assert.equal(malformed, "ERROR 22P02", command("'not-a-uuid'"));
      }
      const [aal1] = p2Run(
        `${p2Session(A, "aal1", { session_id: A.session, exp: Math.floor(Date.now() / 1000) + 3600 })}
         select '=' || outcome from public.consultation_join('${b.consultation}');
         reset role;`,
      );
      assert.equal(aal1, "not_found");
      for (const table of [
        "consultation_timings",
        "consultation_presence_spans",
        "consultation_end_records",
        "consultation_end_proposals",
      ]) {
        for (const role of ["anon", "authenticated", "service_role"]) {
          assert.equal(
            B(
              `select has_table_privilege('${role}', 'public.${table}', 'select') or has_table_privilege('${role}', 'public.${table}', 'insert') or has_table_privilege('${role}', 'public.${table}', 'update') or has_table_privilege('${role}', 'public.${table}', 'delete');`,
            ),
            "f",
            `${role} ${table}`,
          );
        }
        assert.equal(
          as("authenticated", stranger.auth, `select count(*) from public.${table};`, {
            db: BOOKING_DB,
          }),
          "ERROR 42501",
        );
        assert.equal(
          B(
            `select relrowsecurity from pg_class where oid = 'public.${table}'::regclass;`,
          ),
          "t",
        );
      }
      return { answers: [...answers] };
    },
  );

  await check(
    "P2-12b every P2 function is security definer with the pinned search_path (the API commands also with lock_timeout 3s) or an internal function no request role may execute; the API commands are executable by authenticated only",
    () => {
      const rows = JSON.parse(
        B(
          `select json_agg(json_build_object('fn', p.oid::regprocedure::text, 'definer', p.prosecdef, 'config', p.proconfig, 'anon', has_function_privilege('anon', p.oid, 'execute'), 'authenticated', has_function_privilege('authenticated', p.oid, 'execute'), 'service', has_function_privilege('service_role', p.oid, 'execute')))::text
           from pg_proc as p join pg_namespace as n on n.oid = p.pronamespace
           where n.nspname = 'public' and p.proname in (${P2_API.map((name) => lit(name)).join(", ")}, ${P2_INTERNAL.map((name) => lit(name)).join(", ")});`,
        ),
      );
      const api = new Set(P2_API);
      for (const row of rows) {
        const name = row.fn.replace(/\(.*$/, "");
        assert.ok(
          (row.config ?? []).includes("search_path=pg_catalog, pg_temp"),
          `${row.fn} search_path`,
        );
        assert.equal(row.anon, false, `${row.fn} anon`);
        assert.equal(row.service, false, `${row.fn} service_role`);
        if (api.has(name)) {
          assert.equal(row.definer, true, `${row.fn} definer`);
          assert.equal(row.authenticated, true, `${row.fn} authenticated`);
          if (!name.startsWith("consultation_timing_view") && !name.startsWith("staff_consultation_timing")) {
            assert.ok(
              (row.config ?? []).includes("lock_timeout=3s"),
              `${row.fn} lock_timeout`,
            );
          }
        } else {
          assert.equal(row.authenticated, false, `${row.fn} authenticated`);
        }
      }
      return { functions: rows.length };
    },
  );

  await check(
    "P2-12c the integrity triggers refuse span backdating and End record mutation for the owner",
    () => {
      const [backdate, mutate] = p2Run(`
        ${p2Ready(b, 5)}
        ${p2Span(b.consultation, "attorney", -60, 10)}
        ${p2Span(b.consultation, "client", -60, 10)}
        ${p2Advance(b.consultation, 1800)}
        do $g$ begin update public.consultation_presence_spans set first_seen_at = first_seen_at - interval '1 second' where consultation_id = '${b.consultation}'; raise exception 'no refusal'; exception when sqlstate '55000' then null; end $g$;
        select '=refused';
        do $g$ begin update public.consultation_end_records set used_seconds = 1 where consultation_id = '${b.consultation}'; raise exception 'no refusal'; exception when sqlstate '55000' then null; end $g$;
        select '=refused';`).slice(-2);
      assert.deepEqual([backdate, mutate], ["refused", "refused"]);
      return { backdate, mutate };
    },
  );

  await check(
    "P2-9 money isolation under a flow capturing at completion: the automatic completion at E and the client's End request no capture and open one completion_payment_review each; the attorney's early end requests the capture (S11 unchanged)",
    () => {
      const CA = p2Attorney(p2.C);
      const cb = p2Booking(p2.C, CA, 1);
      const reviewOf = `select '=' || count(*) || '|' || (select state from public.payment_transactions where consultation_request_id = '${cb.id}' order by created_at desc limit 1) from public.reconciliation_exceptions where exception_type = 'completion_payment_review' and status = 'open' and canonical_id = (select id from public.payment_transactions where consultation_request_id = '${cb.id}' order by created_at desc limit 1);`;
      const [, , automatic, autoReview] = p2Run(`
        ${p2Ready(cb, 5)}
        ${p2Span(cb.consultation, "attorney", -60, 10)}
        ${p2Span(cb.consultation, "client", -60, 10)}
        ${p2Advance(cb.consultation, 1800)}
        ${p2Facts(cb.consultation)}
        ${reviewOf}`);
      assert.equal(automatic.state, "completed");
      assert.equal(autoReview, "1|authorized");
      const [, , clientEnd, clientReview] = p2Run(`
        ${p2Ready(cb, -3)}
        ${p2SpanNow(cb.consultation, "attorney", 400)}
        ${p2SpanNow(cb.consultation, "client", 400)}
        ${p2AdvanceNow(cb.consultation)}
        ${p2AsClient(cb.client, `select '=' || outcome from public.consultation_client_end('${cb.consultation}', true);`)}
        ${reviewOf}`);
      assert.equal(clientEnd, "completed");
      assert.equal(clientReview, "1|authorized");
      const [, , attorneyEnd, attorneyReview] = p2Run(`
        ${p2Ready(cb, -3)}
        ${p2SpanNow(cb.consultation, "attorney", 400)}
        ${p2SpanNow(cb.consultation, "client", 400)}
        ${p2AdvanceNow(cb.consultation)}
        ${p2AsAttorney(CA, `select '=' || outcome from public.consultation_end_early('${cb.consultation}', 'answered', null);`)}
        ${reviewOf}`);
      assert.equal(attorneyEnd, "completed");
      assert.match(attorneyReview, /^0\|/);
      return { autoReview, clientReview, attorneyReview };
    },
  );

  await check(
    "P2-10 races: a sweep finds a Consultation whose attorney lock is held by another session busy and skips it at once (no wait); the same due instant applied by a tick and then a sweep records once; the attorney's End after the automatic completion answers ended",
    async () => {
      const [, swept] = p2Run(`
        ${p2Ready(b, -2)}
        select '=' || public.consultation_timing_sweep()::text;`);
      assert.ok(typeof swept === "object", JSON.stringify(swept));
      // Another session holds the attorney's advisory lock (7007) while this
      // one advances in sweep mode.
      const holder = spawn(path.join(BIN, "psql"), psqlArgs(BOOKING_DB), {
        env: childEnvironment(),
        cwd: state.tmp,
        ...state.identity.spawn,
      });
      const closed = new Promise((resolve) => holder.on("close", resolve));
      const held = new Promise((resolve, reject) => {
        let out = "";
        holder.stdout.on("data", (chunk) => {
          out += chunk;
          if (out.includes("held")) {
            resolve();
          }
        });
        holder.on("close", () => reject(new Error(`holder closed: ${out}`)));
        setTimeout(() => reject(new Error("holder timeout")), 15000);
      });
      holder.stdin.end(
        `begin; select pg_advisory_xact_lock(hashtext('${A.profile}'), 7007); select 'held'; select pg_sleep(8); rollback;`,
      );
      await held;
      const started = Date.now();
      const contended = rolledBack(`
        ${p2Ready(b, -2)}
        select '=' || public.consultation_timing_advance('${b.consultation}', clock_timestamp(), null, 'system', 'sweep');`);
      const waited = Date.now() - started;
      await closed;
      assert.equal(contended[1], "busy", contended.join("|"));
      assert.ok(waited < 6000, `waited ${waited} ms`);
      const [, tick, sweep, observed] = p2Run(`
        ${p2Ready(b, 5)}
        ${p2Span(b.consultation, "attorney", -300, 7)}
        select '=' || public.consultation_timing_advance('${b.consultation}', ${p2At(7)}, null, 'system', 'tick');
        select '=' || public.consultation_timing_advance('${b.consultation}', ${p2At(7)}, null, 'system', 'sweep');
        select '=' || count(*) from public.audit_events where resource_id = '${b.consultation}' and action_code = 'consultation.started';`);
      assert.equal(tick, "advanced");
      assert.equal(sweep, "unchanged");
      assert.equal(observed, "1");
      const [, ended, end] = p2Run(`
        ${p2Ready(b, -32)}
        ${p2Span(b.consultation, "attorney", -60, 10)}
        ${p2Span(b.consultation, "client", -60, 10)}
        ${p2AdvanceNow(b.consultation)}
        ${p2AsAttorney(A, `select '=' || outcome from public.consultation_end('${b.consultation}');`)}`);
      assert.equal(ended, "advanced");
      assert.equal(end, "ended");
      return { contended: contended[1], waited, tick, sweep, observed, end };
    },
  );

  await check(
    "P2-11 daylight saving: for an attorney in America/Denver the frozen availability end of a 01:00 to 03:30 local window on 2027-03-14 (spring forward) is 1 h 30 min after 01:00 local, R = B - L; +AUTO across the transition is exactly 600 s",
    () => {
      const DA = p2Attorney(p2.R);
      const db = p2Booking(p2.R, DA, 5);
      const [created, facts] = p2Run(`
        create temp table p2_s on commit drop as select timestamptz '2027-03-14 01:00:00 America/Denver' as s;
        update public.availability_rules set active = false where attorney_id = '${DA.profile}';
        insert into public.availability_rules (attorney_id, rule_kind, timezone_name, specific_date, local_start_time, local_end_time, active) values ('${DA.profile}', 'one_time', 'America/Denver', '2027-03-14', '01:00', '03:30', true);
        ${p2Move(db, 0)}
        select '=' || public.consultation_timing_create('${db.consultation}', now());
        ${p2Facts(db.consultation)}`);
      assert.equal(created, "created");
      assert.equal(facts.available, 5400);
      assert.equal(facts.R, 3600);
      return { available: facts.available, R: facts.R };
    },
  );

  await check(
    "P2-13 notifications: the type check is v7 with the three new pairs (a mismatched pair refused), notification_types lists them, the flagged notice is sent once to both participants and links to each one's consultation page",
    () => {
      assert.equal(
        B(
          `select string_agg(conname, ',' order by conname) from pg_constraint where conrelid = 'public.notifications'::regclass and conname like 'notifications_type_v%';`,
        ),
        LATEST_NOTIFICATION_TYPE_CHECK,
      );
      const types = JSON.parse(
        B(`select to_json(public.notification_types())::text;`),
      );
      for (const type of [
        "consultation_joinable",
        "consultation_flagged",
        "consultation_started",
      ]) {
        assert.ok(types.includes(type), type);
      }
      const user = bookingAccount().user;
      const insert = (type, source) =>
        sqlstateOf(
          psql(
            `begin; insert into public.notifications (recipient_user_id, notification_type, source_event_type, source_event_id, channel, state, critical, ack_required, sent_at, delivered_at, created_at) values ('${user}', '${type}', '${source}', '${uid()}', 'in_app', 'delivered', false, false, now(), now(), now()); rollback;`,
            BOOKING_DB,
          ).stderr,
        );
      assert.equal(insert("consultation_flagged", "consultation.review_flagged"), null);
      assert.equal(insert("consultation_flagged", "consultation.started"), "23514");
      assert.equal(insert("consultation_joinable", "consultation.ready"), "23514");
      const [, rows] = p2Run(`
        ${p2Ready(b, 5)}
        ${p2Advance(b.consultation, 1)}
        select '=' || 'x';
        ${ntNotices(`'${b.consultation}'`, "consultation_flagged")}`).slice(-2);
      return { rows };
    },
  );

  await check(
    "P2-14 the sweep is callable directly by the owner only (not by a request role) and answers its counts; without pg_cron the engine migration raised only its notice",
    () => {
      const answer = JSON.parse(
        B("select public.consultation_timing_sweep()::text;"),
      );
      for (const key of ["advanced", "unchanged", "busy", "failed"]) {
        assert.ok(Number.isInteger(answer[key]), key);
      }
      for (const role of ["anon", "authenticated", "service_role"]) {
        assert.equal(
          B(
            `select has_function_privilege('${role}', 'public.consultation_timing_sweep()', 'execute');`,
          ),
          "f",
        );
      }
      return answer;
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
    await checks();
    await batchedChecks();
    await searchChecks();
    await deadlineChecks();
    await typedClaimChecks();
    await talkChecks();
    await refundChecks();
    await notifyChecks();
    await matchChecks();
    await zoneChecks();
    await correctionChecks();
    await retestChecks();
    await p4KeyChecks();
    await p4SettingsChecks();
    await p4GridChecks();
    await p4FitChecks();
    await p4ModelSChecks();
    await p4NoticeChecks();
    await p4PublishChecks();
    await p2Checks();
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
