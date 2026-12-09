// DEV-001 release 6 staging fixes: the attorney's scheduling time zone shown
// to clients (owner direction 2026-12-07: show the attorney's scheduling time
// zone to clients; the scheduling zone only, no private location) and the
// repeated local hour of the one availability expansion (migrations
// 20261223010000 and 20261223020000): disposable local PostgreSQL proof
// (synthetic data only; no hosted database is touched).
//
// Run: node apps/web/tests/dev-001-release6-scheduling-zone-db-proof.mjs
// (PostgreSQL 16 binaries under /usr/lib/postgresql/16/bin). Prints one JSON
// report; exit 0 when every check passes and the cluster is removed.
//
// The harness is the staging fixes proof
// (dev-001-release6-staging-fixes-db-proof.mjs), imported with its own port
// and database names: it starts a disposable cluster, applies every migration
// and builds the booking copy (its synthetic jurisdictions and attorneys,
// whose availability zone is chosen so local midnight is about 12 hours
// away). Every check reads in rolled-back transactions; the expansion checks
// use fixed calendar dates (2026-11-01 and 2027-03-14) and never the time of
// day; the rate limit check plants the current and the next window's counter
// so the minute boundary cannot change the answer.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { assertRegisteredLifecycle } from "./migration-lifecycle.mjs";

globalThis.ROSUNO_STAGING_FIXES_HARNESS = Object.freeze({
  port: 54442,
  prefix: "rosuno_dev001_scheduling_zone",
});
const h = await import("./dev-001-release6-staging-fixes-db-proof.mjs");
const {
  B,
  BOOKING_DB,
  check,
  corrAttorney,
  corrJurisdiction,
  lit,
  psql,
  report,
  sessionLines,
  sha256,
  sqlstateOf,
  uid,
} = h;

const REPOSITORY_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../..",
);
const MIGRATIONS = path.join(REPOSITORY_ROOT, "supabase/migrations");
const PROGRAM_WORK_ITEM = "WI-P2-DEV-001-ENGINEERING-PROGRAM";
const PROGRAM_DECISION = "DEC-20261125-DEV-001-ENGINEERING-PROGRAM";
const RELATIONS_DECISION =
  "DEC-20261207-DEV-001-PROGRAM-RELATIONS-AND-SCHEDULING-SYSTEM";
const ZONE_MIGRATIONS = Object.freeze([
  {
    key: "zone",
    file: "20261223010000_dev_001_attorney_scheduling_zone_public.sql",
    sha256: "9359a4bfee61e3fb0a569a4a0a18ef97135c75212013922fc1224c46c0d98227",
    sequence: 151,
    previous: "20261222060000_dev_001_p2_consultation_timing_corrections",
    decisions: [PROGRAM_DECISION, RELATIONS_DECISION],
  },
  {
    key: "repeated",
    file: "20261223020000_dev_001_availability_repeated_hour_first_occurrence.sql",
    sha256: "6b59bae9dedaba27819e89ea1ef47c297dbc985445baf0de9a0b0fd67dc8d2b9",
    sequence: 152,
    previous: "20261223010000_dev_001_attorney_scheduling_zone_public",
    decisions: [PROGRAM_DECISION],
  },
]);
// The latest definitions before 20261223010000 (kept in schema legacy_sz to
// compare against).
const LEGACY_SOURCE = "20261219020000_dev_001_public_read_rate_limits.sql";
const PROFILE_COLUMNS = Object.freeze([
  "attorney_id uuid",
  "display_name text",
  "headline text",
  "bio text",
  "years_experience smallint",
  "jurisdictions jsonb",
  "practice_areas text[]",
  "available_now boolean",
  "upcoming_windows jsonb",
]);
const CARD_COLUMNS = Object.freeze([
  "attorney_id uuid",
  "next_window_start timestamp with time zone",
  "offers jsonb",
  "focus jsonb",
]);
const API_ACL =
  "{postgres=X/postgres,anon=X/postgres,authenticated=X/postgres}";
const ZONE_COLUMN = "scheduling_timezone_name text";

const world = {};

const read = (name) =>
  JSON.parse(fs.readFileSync(path.join(REPOSITORY_ROOT, name), "utf8"));

// A script in one rolled-back transaction of the booking copy: the owner's
// statements first, then (optionally) as a request role with its headers;
// the last output line, or "ERROR <sqlstate>".
function inTransaction(owner, request = null) {
  const lines = ["begin;", owner];
  if (request !== null) {
    const { role, sub = null, headers = null, statement } = request;
    lines.push(...sessionLines(role, sub));
    if (headers !== null) {
      lines.push(
        `select set_config('request.headers', ${lit(JSON.stringify(headers))}, true) is not null;`,
      );
    }
    lines.push(statement);
  }
  lines.push("rollback;", "");
  const result = psql(lines.join("\n"), BOOKING_DB);
  if (result.status === 0) {
    const out = result.stdout.trim().split("\n");
    return out[out.length - 1];
  }
  return `ERROR ${sqlstateOf(result.stderr)}`;
}

const profileRead = (attorney, jurisdiction) =>
  `select coalesce(json_agg(row_to_json(p))::jsonb::text, '[]') from public.public_attorney_profile(${lit(attorney)}, ${lit(jurisdiction)}) as p;`;
const cardRead = (jurisdiction, attorneys) =>
  `select coalesce(json_agg(row_to_json(c) order by c.attorney_id)::jsonb::text, '[]') from public.public_directory_card_details(${lit(jurisdiction)}, array[${attorneys.map((a) => `${lit(a)}::uuid`).join(", ")}]) as c;`;

function resultColumns(signature) {
  return B(
    `select pg_get_function_result('public.${signature}'::regprocedure);`,
  );
}

function routine(signature) {
  return JSON.parse(
    B(
      `select json_build_object('acl', p.proacl::text, 'volatility', p.provolatile, 'definer', p.prosecdef, 'config', p.proconfig, 'owner', pg_get_userbyid(p.proowner), 'language', l.lanname)::text from pg_proc as p join pg_language as l on l.oid = p.prolang where p.oid = 'public.${signature}'::regprocedure;`,
    ),
  );
}

// The two reads as 20261219020000 defined them, in schema legacy_sz.
function legacyCopy() {
  const text = fs.readFileSync(path.join(MIGRATIONS, LEGACY_SOURCE), "utf8");
  const block = (name) => {
    const start = text.indexOf(`create or replace function public.${name}(`);
    assert.ok(start >= 0, name);
    const end = text.indexOf(
      "$function$;",
      text.indexOf("$function$", start) + 10,
    );
    assert.ok(end > start, name);
    return text
      .slice(start, end + "$function$;".length)
      .replace(`public.${name}(`, `legacy_sz.${name}(`);
  };
  B(
    `create schema legacy_sz;
     ${block("public_attorney_profile")}
     ${block("public_directory_card_details")}`,
  );
}

// ---------------------------------------------------------------------------
// The world: a listed attorney (availability in the booking world's zone), a
// listed attorney with a stored scheduling zone, and an unlisted one.
// ---------------------------------------------------------------------------

function seed() {
  legacyCopy();
  world.J = corrJurisdiction("SZJ", {});
  world.other = corrJurisdiction("SZK", {});
  world.ruleZone = corrAttorney("SZ Synthetic Rule Zone", [world.J]);
  world.stored = corrAttorney("SZ Synthetic Stored Zone", [world.J]);
  B(
    `insert into public.attorney_time_zones (attorney_id, timezone_name) values ('${world.stored.profile}', 'America/Denver');`,
  );
  world.unlisted = corrAttorney("SZ Synthetic Paused", [world.J]);
  B(
    `update public.attorney_marketplace_listings set listing_state = 'paused', changed_at = statement_timestamp() where attorney_id = '${world.unlisted.profile}';`,
  );
  world.ruleZoneName = B(
    `select public.attorney_effective_zone('${world.ruleZone.profile}');`,
  );
}

// ---------------------------------------------------------------------------
// Checks
// ---------------------------------------------------------------------------

async function registrationChecks() {
  await check(
    "SZ-MIG-1 both migrations follow migration 150 in order with their pinned bytes, are registered (sequences 151 and 152, each depending on the one before, the Program work item and decision, 151 also the relations and scheduling decision, a rollback plan and a valid lifecycle), are Program migration refs, and the owner direction is a fact line of the relations and scheduling decision",
    () => {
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
      const registered = read(
        "governance/migrations/reviewed-migrations.json",
      ).migrations;
      const program = read("governance/work-items/index.json").work_items.find(
        (item) => item.work_item_id === PROGRAM_WORK_ITEM,
      );
      const detail = {};
      for (const m of ZONE_MIGRATIONS) {
        const at = files.indexOf(m.file);
        assert.ok(at > 0, m.file);
        assert.equal(files[at - 1], `${m.previous}.sql`);
        assert.equal(
          sha256(fs.readFileSync(path.join(MIGRATIONS, m.file))),
          m.sha256,
          m.file,
        );
        const id = m.file.replace(/\.sql$/, "");
        const row = registered.find(
          (r) => r.artifact_path === `supabase/migrations/${m.file}`,
        );
        assert.ok(row, `${m.file} is registered`);
        assert.equal(row.migration_id, id);
        assert.equal(row.migration_kind, "product");
        assert.equal(row.sequence, m.sequence);
        assert.equal(
          row.sequence,
          registered.find((r) => r.migration_id === m.previous).sequence + 1,
        );
        assert.deepEqual(row.depends_on, [m.previous]);
        assert.ok(row.work_item_refs.includes(PROGRAM_WORK_ITEM));
        assert.deepEqual(row.decision_refs, m.decisions);
        assert.ok(typeof row.rollback_plan === "string" && row.rollback_plan);
        assert.ok(
          program.migration_refs.includes(id),
          `${id} is a Program ref`,
        );
        detail[m.key] = {
          sequence: row.sequence,
          sha256: m.sha256,
          lifecycle: assertRegisteredLifecycle(row),
        };
      }
      const decision = read("governance/decision-log.json").decisions.find(
        (d) => d.decision_id === RELATIONS_DECISION,
      );
      assert.ok(
        decision.evidence.some(
          (line) =>
            line.startsWith(
              "Owner direction, 2026-12-07 (session): show the attorney's scheduling time zone to clients; the scheduling zone only, no private location",
            ) && line.includes(ZONE_MIGRATIONS[0].file.replace(/\.sql$/, "")),
        ),
      );
      assert.ok(program.decision_refs.includes(RELATIONS_DECISION));
      return detail;
    },
  );
}

async function readChecks() {
  await check(
    "SZ-1 the public profile answers a listed attorney's scheduling zone (the IANA name attorney_effective_zone answers: the earliest rule's zone when none is stored, the stored zone otherwise), to anon and to an authenticated client alike; an unlisted, unknown or null attorney answers no row",
    () => {
      const one = (attorney, role = "anon", sub = null) =>
        JSON.parse(
          inTransaction("", {
            role,
            sub,
            statement: profileRead(attorney, world.J),
          }),
        );
      const ruleZone = one(world.ruleZone.profile);
      assert.equal(ruleZone.length, 1);
      assert.equal(ruleZone[0].attorney_id, world.ruleZone.profile);
      assert.equal(ruleZone[0].scheduling_timezone_name, world.ruleZoneName);
      assert.match(world.ruleZoneName, /^(UTC|Etc\/GMT[+-]\d{1,2})$/);
      const stored = one(world.stored.profile);
      assert.equal(stored[0].scheduling_timezone_name, "America/Denver");
      const client = one(world.stored.profile, "authenticated", uid());
      assert.equal(client[0].scheduling_timezone_name, "America/Denver");
      assert.deepEqual(one(world.unlisted.profile), []);
      assert.deepEqual(one(uid()), []);
      assert.deepEqual(one(null), []);
      return {
        ruleZone: world.ruleZoneName,
        stored: stored[0].scheduling_timezone_name,
      };
    },
  );
  await check(
    "SZ-2 the directory card details answer each listed attorney's scheduling zone; an unlisted or unknown attorney, or one not listed in the jurisdiction asked, is omitted as before",
    () => {
      const rows = JSON.parse(
        inTransaction("", {
          role: "anon",
          statement: cardRead(world.J, [
            world.ruleZone.profile,
            world.stored.profile,
            world.unlisted.profile,
            uid(),
          ]),
        }),
      );
      const zones = Object.fromEntries(
        rows.map((r) => [r.attorney_id, r.scheduling_timezone_name]),
      );
      assert.deepEqual(zones, {
        [world.ruleZone.profile]: world.ruleZoneName,
        [world.stored.profile]: "America/Denver",
      });
      assert.deepEqual(
        JSON.parse(
          inTransaction("", {
            role: "anon",
            statement: cardRead(world.other, [world.stored.profile]),
          }),
        ),
        [],
      );
      return zones;
    },
  );
  await check(
    "SZ-3 null when the attorney has no effective zone (no stored zone and no active rule): both reads still list the attorney and answer every other column",
    () => {
      const owner = `update public.availability_rules set active = false where attorney_id = '${world.ruleZone.profile}' and active;`;
      const profile = JSON.parse(
        inTransaction(owner, {
          role: "anon",
          statement: profileRead(world.ruleZone.profile, world.J),
        }),
      );
      assert.equal(profile.length, 1);
      assert.equal(profile[0].scheduling_timezone_name, null);
      assert.equal(profile[0].display_name, "SZ Synthetic Rule Zone");
      const cards = JSON.parse(
        inTransaction(owner, {
          role: "anon",
          statement: cardRead(world.J, [world.ruleZone.profile]),
        }),
      );
      assert.equal(cards.length, 1);
      assert.equal(cards[0].scheduling_timezone_name, null);
      return { profile: profile[0].scheduling_timezone_name };
    },
  );
  await check(
    "SZ-4 exactly one column is added to each read (scheduling_timezone_name text, last); no other location field; signature, language, volatility, security definer, search_path, owner and privileges unchanged (anon and authenticated execute, service_role none); attorney_effective_zone itself is still executable by no API role",
    () => {
      const profile = "public_attorney_profile(uuid,uuid)";
      const card = "public_directory_card_details(uuid,uuid[])";
      assert.equal(
        resultColumns(profile),
        `TABLE(${[...PROFILE_COLUMNS, ZONE_COLUMN].join(", ")})`,
      );
      assert.equal(
        resultColumns(card),
        `TABLE(${[...CARD_COLUMNS, ZONE_COLUMN].join(", ")})`,
      );
      // The legacy definitions answered exactly the earlier columns.
      assert.equal(
        B(
          `select pg_get_function_result('legacy_sz.public_attorney_profile(uuid,uuid)'::regprocedure);`,
        ),
        `TABLE(${PROFILE_COLUMNS.join(", ")})`,
      );
      assert.equal(
        B(
          `select pg_get_function_result('legacy_sz.public_directory_card_details(uuid,uuid[])'::regprocedure);`,
        ),
        `TABLE(${CARD_COLUMNS.join(", ")})`,
      );
      for (const signature of [profile, card]) {
        const shape = routine(signature);
        assert.deepEqual(shape, {
          acl: API_ACL,
          volatility: "v",
          definer: true,
          config: ["search_path=pg_catalog, pg_temp"],
          owner: "postgres",
          language: "plpgsql",
        });
        assert.equal(
          B(
            `select string_agg(r, ',' order by r) from unnest(array['anon','authenticated','service_role']) as r where has_function_privilege(r, 'public.${signature}', 'execute');`,
          ),
          "anon,authenticated",
          signature,
        );
      }
      assert.equal(
        B(
          `select coalesce(string_agg(r, ',' order by r), '') from unnest(array['anon','authenticated','service_role']) as r where has_function_privilege(r, 'public.attorney_effective_zone(uuid)', 'execute');`,
        ),
        "",
      );
      // One overload of each read.
      assert.equal(
        B(
          `select count(*) from pg_proc where pronamespace = 'public'::regnamespace and proname in ('public_attorney_profile', 'public_directory_card_details');`,
        ),
        "2",
      );
      return { profile: resultColumns(profile), card: resultColumns(card) };
    },
  );
  await check(
    "SZ-5 legacy behaviour unchanged: for every attorney of the booking copy in every jurisdiction (listed, unlisted, with and without a zone), each read answers exactly the rows and columns the 20261219020000 definition answers, plus the zone",
    () => {
      // An instant read from the clock of each call (the first window starting
      // now, the horizon's end) is the same token in both answers; every
      // instant on the grid (whole minutes) is compared as answered.
      const nowFree = (text) =>
        `regexp_replace(${text}, '[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:([0-9]{2}[.][0-9]+|0[1-9]|[1-5][0-9])[+]00:00', 'NOW', 'g')`;
      const compare = (owner) =>
        inTransaction(owner, {
          role: "postgres",
          statement: `with
            a as (select id from public.attorney_profiles),
            j as (select id from public.jurisdictions),
            p_new as (
              select a.id as a, j.id as j, ${nowFree("(to_jsonb(p) - 'scheduling_timezone_name')::text")} as row
              from a cross join j cross join lateral public.public_attorney_profile(a.id, j.id) as p),
            p_old as (
              select a.id as a, j.id as j, ${nowFree("to_jsonb(p)::text")} as row
              from a cross join j cross join lateral legacy_sz.public_attorney_profile(a.id, j.id) as p),
            c_new as (
              select a.id as a, j.id as j, ${nowFree("(to_jsonb(c) - 'scheduling_timezone_name')::text")} as row
              from a cross join j cross join lateral public.public_directory_card_details(j.id, array[a.id]) as c),
            c_old as (
              select a.id as a, j.id as j, ${nowFree("to_jsonb(c)::text")} as row
              from a cross join j cross join lateral legacy_sz.public_directory_card_details(j.id, array[a.id]) as c)
            select json_build_object(
              'profile_rows', (select count(*) from p_new),
              'profile_diff', (select count(*) from ((select * from p_new except all select * from p_old) union all (select * from p_old except all select * from p_new)) as d),
              'card_rows', (select count(*) from c_new),
              'card_diff', (select count(*) from ((select * from c_new except all select * from c_old) union all (select * from c_old except all select * from c_new)) as d),
              -- The first differing rows, if any (empty when none).
              'differences', (select coalesce(json_agg(d), '[]') from (
                (select 'profile' as read, x.row from ((select * from p_new except all select * from p_old) union all (select * from p_old except all select * from p_new)) as x limit 4)
                union all
                (select 'card', x.row from ((select * from c_new except all select * from c_old) union all (select * from c_old except all select * from c_new)) as x limit 4)) as d))::jsonb::text;`,
        });
      // As seeded (every zone set), then with the rule-zone attorney's rules
      // deactivated (no effective zone: null).
      const detail = {};
      for (const [name, owner] of [
        ["zones", ""],
        [
          "no_zone",
          `update public.availability_rules set active = false where attorney_id = '${world.ruleZone.profile}' and active;`,
        ],
      ]) {
        const result = JSON.parse(compare(owner));
        assert.ok(result.profile_rows > 0, `${name}: some profile rows`);
        assert.ok(result.card_rows > 0, `${name}: some card rows`);
        assert.equal(
          result.profile_diff,
          0,
          JSON.stringify(result.differences),
        );
        assert.equal(result.card_diff, 0, JSON.stringify(result.differences));
        assert.deepEqual(result.differences, []);
        detail[name] = result;
      }
      return detail;
    },
  );
  await check(
    "SZ-6 the same public read rate limit: each read is still counted first (perform public.public_read_admit('<name>') as its first statement, once), one anonymous read counts one hit for its source, and a source over the limit is refused with SQLSTATE PT429 before any row",
    () => {
      for (const name of [
        "public_attorney_profile",
        "public_directory_card_details",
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
          `perform public.public_read_admit('${name}'); -- DEV-001 release 6 pass 18g`,
          name,
        );
        assert.equal(body.split("public_read_admit(").length, 2, name);
      }
      const bucket = (address) =>
        `sha256(convert_to('direct:${address}', 'UTF8'))`;
      const counted = (statement, address) =>
        inTransaction("", {
          role: "anon",
          headers: { "cf-connecting-ip": address },
          statement: `${statement}
            reset role;
            select sum(hits) from public.public_read_rate_windows where bucket = ${bucket(address)};`,
        });
      assert.equal(
        counted(profileRead(world.stored.profile, world.J), "198.51.100.151"),
        "1",
      );
      assert.equal(
        counted(cardRead(world.J, [world.stored.profile]), "198.51.100.152"),
        "1",
      );
      // The source's current and next window already at the limit (a shard
      // no backend uses), so the minute boundary changes nothing.
      const full = (address) =>
        `insert into public.public_read_rate_windows (bucket, window_start, shard, hits)
         select ${bucket(address)}, w, 0, 600
         from (values (date_bin(interval '1 minute', clock_timestamp(), timestamptz '2000-01-01 00:00:00+00')),
                      (date_bin(interval '1 minute', clock_timestamp(), timestamptz '2000-01-01 00:00:00+00') + interval '1 minute')) as v(w);`;
      const refused = {};
      for (const [name, statement, address] of [
        [
          "profile",
          profileRead(world.stored.profile, world.J),
          "198.51.100.153",
        ],
        ["card", cardRead(world.J, [world.stored.profile]), "198.51.100.154"],
      ]) {
        refused[name] = inTransaction(full(address), {
          role: "anon",
          headers: { "cf-connecting-ip": address },
          statement,
        });
        assert.equal(refused[name], "ERROR PT429", name);
      }
      return refused;
    },
  );
}

// ---------------------------------------------------------------------------
// The repeated local hour (migration 20261223020000), on fixed dates: the
// first occurrence when the clocks go back, still left out when they go
// forward; Phoenix (no daylight time) unchanged.
// ---------------------------------------------------------------------------

const RULES = Object.freeze([
  // America/Los_Angeles, 2026-11-01 (01:00 to 01:59 happens twice).
  ["America/Los_Angeles", "2026-11-01", "00:00", "02:00"],
  ["America/Los_Angeles", "2026-11-01", "01:00", "03:00"],
  ["America/Los_Angeles", "2026-11-01", "00:00", "01:30"],
  // America/Los_Angeles, 2027-03-14 (02:00 to 02:59 does not happen).
  ["America/Los_Angeles", "2027-03-14", "01:00", "04:00"],
  ["America/Los_Angeles", "2027-03-14", "02:30", "04:00"],
  ["America/Los_Angeles", "2027-03-14", "01:00", "02:30"],
  // America/Phoenix on the same dates.
  ["America/Phoenix", "2026-11-01", "01:00", "03:00"],
  ["America/Phoenix", "2027-03-14", "02:30", "04:00"],
]);
const EXPECTED = Object.freeze([
  "America/Los_Angeles|2026-11-01|00:00-02:00 => 2026-11-01T07:00:00Z/2026-11-01T10:00:00Z",
  "America/Los_Angeles|2026-11-01|01:00-03:00 => 2026-11-01T08:00:00Z/2026-11-01T11:00:00Z",
  "America/Los_Angeles|2026-11-01|00:00-01:30 => 2026-11-01T07:00:00Z/2026-11-01T08:30:00Z",
  "America/Los_Angeles|2027-03-14|01:00-04:00 => 2027-03-14T09:00:00Z/2027-03-14T11:00:00Z",
  "America/Phoenix|2026-11-01|01:00-03:00 => 2026-11-01T08:00:00Z/2026-11-01T10:00:00Z",
  "America/Phoenix|2027-03-14|02:30-04:00 => 2027-03-14T09:30:00Z/2027-03-14T11:00:00Z",
]);
// The rule set planted for the expansion's attorney (one-time rules: their
// own dates only), inside the rolled-back transaction.
const plantRules = (attorney) =>
  `update public.availability_rules set active = false where attorney_id = '${attorney}' and active;
   ${RULES.map(
     ([zone, date, start, end]) =>
       `insert into public.availability_rules (attorney_id, rule_kind, timezone_name, specific_date, local_start_time, local_end_time, active) values ('${attorney}', 'one_time', ${lit(zone)}, '${date}', '${start}', '${end}', true);`,
   ).join("\n")}`;
const utc = (column) =>
  `to_char(${column} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')`;

async function expansionChecks() {
  await check(
    "SZ-7 the one expansion (scheduling_expand_availability) on fixed dates: Los Angeles on 2026-11-01 offers 00:00-02:00 as 07:00Z-10:00Z (as before) and now 01:00-03:00 as 08:00Z-11:00Z and 00:00-01:30 as 07:00Z-08:30Z (a repeated local time is its first occurrence; both were left out before); on 2027-03-14 01:00-04:00 is 09:00Z-11:00Z and windows starting or ending in the skipped hour stay left out; Phoenix is unchanged",
    () => {
      const attorney = world.ruleZone.profile;
      const of = (from, to) =>
        inTransaction(plantRules(attorney), {
          role: "postgres",
          statement: `select coalesce(string_agg(w.timezone_name || '|' || w.local_date || '|' || to_char(r.local_start_time, 'HH24:MI') || '-' || to_char(r.local_end_time, 'HH24:MI') || ' => ' || ${utc("w.window_start")} || '/' || ${utc("w.window_end")}, ';' order by w.window_start, w.window_end, w.timezone_name), '')
            from public.scheduling_expand_availability('${attorney}', '${from}', '${to}') as w join public.availability_rules as r on r.id = w.rule_id;`,
        });
      const fall = of("2026-10-31", "2026-11-02").split(";");
      const spring = of("2027-03-13", "2027-03-15").split(";");
      const sortKey = (line) => line.split(" => ")[1] + line.split("|")[0];
      assert.deepEqual(
        [...fall, ...spring].sort((a, b) =>
          sortKey(a).localeCompare(sortKey(b)),
        ),
        [...EXPECTED].sort((a, b) => sortKey(a).localeCompare(sortKey(b))),
      );
      world.expanded = [...fall, ...spring];
      return { fall, spring };
    },
  );
  await check(
    "SZ-8 the earlier rule (scheduling_local_instant: an ambiguous or nonexistent local time is no instant) left out exactly the two windows with a repeated start or end and nothing else; Phoenix's windows equal both the earlier rule and the plain conversion",
    () => {
      const earlier = inTransaction(plantRules(world.ruleZone.profile), {
        role: "postgres",
        statement: `select coalesce(string_agg(r.timezone_name || '|' || r.specific_date || '|' || to_char(r.local_start_time, 'HH24:MI') || '-' || to_char(r.local_end_time, 'HH24:MI') || ' => ' || ${utc("x.s")} || '/' || ${utc("x.e")}, ';' order by x.s, x.e, r.timezone_name), '')
          from public.availability_rules as r
          cross join lateral (select public.scheduling_local_instant(r.specific_date + r.local_start_time, r.timezone_name) as s,
                                     public.scheduling_local_instant(r.specific_date + r.local_end_time, r.timezone_name) as e) as x
          where r.attorney_id = '${world.ruleZone.profile}' and r.active and x.s is not null and x.e is not null and x.s < x.e;`,
      });
      const before = earlier.split(";");
      const added = world.expanded.filter((line) => !before.includes(line));
      assert.deepEqual(added.sort(), [
        "America/Los_Angeles|2026-11-01|00:00-01:30 => 2026-11-01T07:00:00Z/2026-11-01T08:30:00Z",
        "America/Los_Angeles|2026-11-01|01:00-03:00 => 2026-11-01T08:00:00Z/2026-11-01T11:00:00Z",
      ]);
      assert.deepEqual(
        before.filter((line) => !world.expanded.includes(line)),
        [],
      );
      const plain = inTransaction(plantRules(world.ruleZone.profile), {
        role: "postgres",
        statement: `select string_agg(r.specific_date || '|' || ${utc("((r.specific_date + r.local_start_time) at time zone r.timezone_name)")} || '/' || ${utc("((r.specific_date + r.local_end_time) at time zone r.timezone_name)")}, ';' order by r.specific_date)
          from public.availability_rules as r where r.attorney_id = '${world.ruleZone.profile}' and r.timezone_name = 'America/Phoenix';`,
      });
      assert.equal(
        plain,
        "2026-11-01|2026-11-01T08:00:00Z/2026-11-01T10:00:00Z;2027-03-14|2027-03-14T09:30:00Z/2027-03-14T11:00:00Z",
      );
      const phoenix = (lines) =>
        lines.filter((line) => line.startsWith("America/Phoenix|"));
      assert.deepEqual(phoenix(world.expanded), phoenix(before));
      return { added, phoenix: phoenix(world.expanded) };
    },
  );
  await check(
    "SZ-9 the other two readers use the same rule: consultation_availability_windows (the reference row's windows, now the expansion's own) answers exactly the expansion's windows, and the publish preview of rules not yet stored (scheduling_set_rule_windows) answers the same windows for the same rules",
    () => {
      const attorney = world.ruleZone.profile;
      const windows = (statement) =>
        inTransaction(plantRules(attorney), {
          role: "postgres",
          statement: `select coalesce(string_agg(${utc("w.window_start")} || '/' || ${utc("w.window_end")}, ';' order by w.window_start, w.window_end), '') from (${statement}) as w;`,
        });
      const changes = JSON.stringify(
        RULES.map(([zone, date, start, end]) => ({
          op: "add_rule",
          rule_kind: "one_time",
          timezone_name: zone,
          weekday: null,
          specific_date: date,
          local_start_time: start,
          local_end_time: end,
          effective_from: null,
          effective_until: null,
        })),
      );
      const detail = {};
      for (const [from, to] of [
        ["2026-10-31", "2026-11-02"],
        ["2027-03-13", "2027-03-15"],
      ]) {
        const expanded = windows(
          `select window_start, window_end from public.scheduling_expand_availability('${attorney}', '${from}', '${to}')`,
        );
        const reference = windows(
          `select window_start, window_end from public.consultation_availability_windows('${attorney}', '${from}', '${to}')`,
        );
        const preview = windows(
          `select window_start, window_end from public.scheduling_set_rule_windows(${lit(changes)}::jsonb, '${from}', '${to}')`,
        );
        assert.ok(expanded.length > 0, from);
        assert.equal(reference, expanded, from);
        assert.equal(preview, expanded, from);
        detail[from] = expanded;
      }
      // The skipped hour stays out of the preview too.
      assert.equal(
        windows(
          `select window_start, window_end from public.scheduling_set_rule_windows('[{"op":"add_rule","rule_kind":"one_time","timezone_name":"America/Los_Angeles","specific_date":"2027-03-14","local_start_time":"02:30","local_end_time":"04:00"},{"op":"add_rule","rule_kind":"one_time","timezone_name":"America/Los_Angeles","specific_date":"2027-03-14","local_start_time":"01:00","local_end_time":"02:30"}]'::jsonb, '2027-03-13', '2027-03-15')`,
        ),
        "",
      );
      return detail;
    },
  );
}

async function main() {
  report.proof =
    "DEV-001 release 6 staging fixes: the attorney's scheduling time zone in the public reads and the repeated local hour of the one availability expansion, disposable local PostgreSQL proof";
  let error = null;
  try {
    h.startCluster();
    h.migrate();
    seed();
    await registrationChecks();
    await readChecks();
    await expansionChecks();
  } catch (caught) {
    error = caught;
    report.error = String(caught?.stack ?? caught);
  }
  const cleaned = h.teardown();
  report.cleanup = cleaned;
  report.summary = {
    checks: report.checks.length,
    passed: report.checks.filter((c) => c.result === "PASS").length,
    failed: report.checks.filter((c) => c.result === "FAIL").length,
  };
  report.duration_ms = Date.now() - started;
  const failed = h.failed || error !== null;
  report.result = failed ? "FAIL" : cleaned ? "PASS" : "CLEANUP-FAILED";
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  process.exitCode = failed ? 1 : cleaned ? 0 : 2;
}

const started = Date.now();
await main();
