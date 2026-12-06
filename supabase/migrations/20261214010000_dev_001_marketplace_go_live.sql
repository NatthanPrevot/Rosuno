-- DEV-001 engineering program (WI-P2-DEV-001-ENGINEERING-PROGRAM, DEC-20261125-DEV-001-ENGINEERING-PROGRAM): the
-- attorney's explicit marketplace activation, "Go live" (release 6, pass 18a; owner decision register row 38, approved:
-- an explicit Go live once every requirement is met; and the owner's directive of 2026-12-01 on the applicant
-- workspace: attorneys never appear publicly before the mandatory verification, security and publication requirements
-- are satisfied, public listing eligibility is told apart from consultation booking readiness, and unavailable
-- attorneys are never presented as bookable; two-step sign-in stays a requirement of activation as adopted in
-- DEC-20261201-MFA-ACTIVATION).
--
-- What changes, and nothing else:
-- - The activation state. public.attorney_marketplace_listings holds, per Attorney Profile, the attorney's own choice:
--   live (gone live) or paused (listing paused by the attorney), with the instant it last changed. No row means the
--   attorney has never gone live. Rows are written only by attorney_set_marketplace_listing (and by this migration's
--   backfill), are never deleted or truncated, and keep their attorney and creation instant
--   (attorney_marketplace_listing_guard, every role); no API role holds any privilege on the relation, and its row
--   security has no policy.
-- - Listing. An attorney is listed (discovery_attorney_listed, discovery_jurisdiction_listed, the presented set
--   discovery_presented_set_filtered and the public profile public_attorney_profile, which every public read, booking
--   start, card, rating, filter, referral and staff count goes through) only while their state is live, in addition
--   to every existing condition (approved profile, active account, recorded second factor, a licence in the
--   jurisdiction, presentable name, an eligible assessment, a jurisdiction not closed to the marketplace).
--   request_create refuses a Request (not_available, not_listed) for an attorney who is not live, before anything is
--   written. The state is the profile's, never the attorney's session: a live attorney stays listed while signed out
--   (Talk Now alone needs the attorney's present session; attorney_set_instant_intent and scheduling_touch_session are
--   unchanged).
-- - Going live. attorney_set_marketplace_listing(go_live | pause) acts on the caller's own approved Attorney Profile
--   from a session verified with a second factor (aal2, lock_current_attorney_profile) only; go_live is accepted only
--   when every requirement is met (attorney_marketplace_requirements: the approved profile and active account, the
--   recorded second factor, a presentable public name, at least one jurisdiction where the attorney would be listed
--   but for going live (discovery_attorney_listable, the listing rule before this migration), and booking readiness:
--   at least one current consultation offer, which always carries a fee, and at least one active weekly availability
--   rule that has not ended); pause is accepted while live. Each change writes one audit event
--   (attorney_marketplace_listing_changed, before and after state). Outcomes: live, paused, unchanged, not_ready,
--   invalid, denied.
-- - Reads. attorney_marketplace_activation answers the caller's own state and each requirement (the workspace's
--   checklist and the Go live button), under the preparation scope's assurance (attorney_assurance_met, as
--   attorney_listing_readiness). staff_attorney_marketplace_listings answers the state of the given Attorney Profiles
--   and staff_approved_unlisted_attorneys the approved profiles listed nowhere (the review queue's "Approved: not
--   listed" tab), both for a global manage_attorney_verification grant at aal2 and never the caller's own profile.
-- - The backfill. Every attorney listed in at least one jurisdiction at this migration (by the listing rule before
--   it) is recorded live at the migration's one instant, so live profiles stay live; it writes no audit event (as the
--   enrolment backfill of 20261213010000).
--
-- Replaced forward, each from its latest definition (20261213010000) byte-for-byte with only the marked DEV-001
-- release 6 (pass 18a) lines (signature, volatility, security mode, search_path, lock timeout, owner and privileges
-- kept): discovery_attorney_listed, discovery_jurisdiction_listed, discovery_presented_set_filtered,
-- public_attorney_profile and request_create; their comments are restated at the end with one sentence appended.
-- Added: the relation, its guard trigger and function, the commands and reads above (EXECUTE for authenticated only)
-- and the internal helpers attorney_marketplace_live, discovery_attorney_listable and
-- attorney_marketplace_requirements (executable by no API role). No other relation, column, constraint, index,
-- trigger, policy, type, capability code, seed or default is added or changed, and no other function is replaced,
-- dropped or altered.
--
-- Rollback is forward-only: a separately authorized corrective migration may restore the 20261213010000 bodies and
-- comments of the five replaced functions (listing without the activation state) and drop the added functions; the
-- relation and the states and audit events written meanwhile stay as recorded.

-- ---------------------------------------------------------------------------
-- The activation state.
-- ---------------------------------------------------------------------------

create table public.attorney_marketplace_listings (
  attorney_id uuid primary key,
  listing_state text not null,
  changed_at timestamptz not null,
  created_at timestamptz not null default statement_timestamp(),
  constraint attorney_marketplace_listings_attorney_id_fkey
    foreign key (attorney_id)
    references public.attorney_profiles (id)
    on update restrict
    on delete restrict,
  constraint attorney_marketplace_listings_state_check
    check (listing_state in ('live', 'paused')),
  constraint attorney_marketplace_listings_changed_check
    check (changed_at >= created_at - interval '1 second')
);

-- Never deleted or truncated; the attorney and the creation instant never change. For every role.
create function public.attorney_marketplace_listing_guard()
returns trigger
language plpgsql
security invoker
set search_path = pg_catalog, pg_temp
as $function$
begin
  if tg_op = 'TRUNCATE' or tg_op = 'DELETE' then
    raise exception 'public.attorney_marketplace_listings rows are never deleted'
      using errcode = '55000';
  end if;
  if tg_op = 'UPDATE'
     and (new.attorney_id is distinct from old.attorney_id
          or new.created_at is distinct from old.created_at) then
    raise exception 'a marketplace listing state keeps its attorney and creation instant'
      using errcode = '55000';
  end if;
  return new;
end;
$function$;

create trigger attorney_marketplace_listings_guard
before insert or update or delete on public.attorney_marketplace_listings
for each row
execute function public.attorney_marketplace_listing_guard();

create trigger attorney_marketplace_listings_no_truncate
before truncate on public.attorney_marketplace_listings
for each statement
execute function public.attorney_marketplace_listing_guard();

alter table public.attorney_marketplace_listings enable row level security;

revoke all on table public.attorney_marketplace_listings
  from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- The internal helpers.
-- ---------------------------------------------------------------------------

-- Whether the attorney has gone live and not paused.
create function public.attorney_marketplace_live(p_attorney uuid)
returns boolean
language sql
stable
security invoker
set search_path = pg_catalog, pg_temp
as $function$
  select exists (
    select 1
    from public.attorney_marketplace_listings as m
    where m.attorney_id = p_attorney
      and m.listing_state = 'live'
  );
$function$;

-- The listing rule before this migration (discovery_attorney_listed as of 20261213010000): whether the attorney would
-- be listed in the jurisdiction now but for going live.
create function public.discovery_attorney_listable(p_attorney uuid, p_jurisdiction uuid)
returns boolean
language sql
stable
security invoker
set search_path = pg_catalog, pg_temp
as $function$
  select p_attorney is not null
    and p_jurisdiction is not null
    -- DEV-001 release 5: a jurisdiction on the waitlist, restricted or suspended lists nobody.
    and not public.jurisdiction_marketplace_closed(p_jurisdiction)
    and exists (
      select 1
      from (
        select p.id, p.display_name
        from public.attorney_profiles as p
        join public.users as u on u.id = p.user_id
        where p.profile_state = 'approved'
          and u.account_state = 'active'
          -- DEV-001 release 6 (DEC-20261201-MFA-ACTIVATION): listed only with a recorded second factor.
          and u.mfa_enrolled_at is not null
          and exists (
            select 1 from public.licenses as l
            where l.attorney_id = p.id and l.jurisdiction_id = p_jurisdiction
          )
        order by p.id
        limit 500
      ) as c
      where c.id = p_attorney
        and public.discovery_presentable_text(c.display_name) is not null
        and (public.eligibility_assessment(c.id, p_jurisdiction, null, clock_timestamp()) ->> 'result')
            = 'eligible'
    );
$function$;

-- Each requirement of going live for one attorney: the recorded second factor, a presentable public name, the
-- jurisdictions where the attorney would be listed but for going live (at most 20 licensed jurisdictions are read),
-- the current consultation offers (each carries a fee) and the active weekly availability rules that have not ended
-- (each counted to 100), and whether all are met with an approved profile and an active account.
create function public.attorney_marketplace_requirements(p_attorney uuid)
returns table (
  two_step_enrolled boolean,
  name_presentable boolean,
  listable_jurisdictions uuid[],
  current_offers integer,
  weekly_rules integer,
  ready boolean
)
language sql
stable
security invoker
set search_path = pg_catalog, pg_temp
as $function$
  with me as (
    select p.id, p.profile_state, p.display_name, u.account_state, u.mfa_enrolled_at
    from public.attorney_profiles as p
    join public.users as u on u.id = p.user_id
    where p.id = p_attorney
  ),
  licensed as (
    select l.jurisdiction_id
    from public.licenses as l
    where l.attorney_id = p_attorney
    group by l.jurisdiction_id
    order by l.jurisdiction_id
    limit 20
  ),
  listable as (
    select coalesce(array_agg(x.jurisdiction_id order by x.jurisdiction_id), array[]::uuid[]) as ids
    from licensed as x
    where public.discovery_attorney_listable(p_attorney, x.jurisdiction_id)
  ),
  counted as (
    select
      (
        select count(*)::integer
        from (
          select 1
          from public.attorney_consultation_offers as o
          where o.attorney_id = p_attorney
            and o.withdrawn_at is null
          limit 100
        ) as c
      ) as offers,
      (
        select count(*)::integer
        from (
          select 1
          from public.availability_rules as r
          where r.attorney_id = p_attorney
            and r.active
            and r.rule_kind = 'recurring'
            and (r.effective_until is null
                 or r.effective_until >= (clock_timestamp() at time zone 'UTC')::date)
          limit 100
        ) as c
      ) as rules
  )
  select
    me.mfa_enrolled_at is not null,
    public.discovery_presentable_text(me.display_name) is not null,
    listable.ids,
    counted.offers,
    counted.rules,
    me.profile_state = 'approved'
      and me.account_state = 'active'
      and me.mfa_enrolled_at is not null
      and public.discovery_presentable_text(me.display_name) is not null
      and cardinality(listable.ids) > 0
      and counted.offers > 0
      and counted.rules > 0
  from me
  cross join listable
  cross join counted;
$function$;

-- ---------------------------------------------------------------------------
-- The backfill: every attorney listed now stays listed.
-- ---------------------------------------------------------------------------

insert into public.attorney_marketplace_listings (attorney_id, listing_state, changed_at, created_at)
select p.id, 'live', statement_timestamp(), statement_timestamp()
from public.attorney_profiles as p
where exists (
  select 1
  from (
    select l.jurisdiction_id
    from public.licenses as l
    where l.attorney_id = p.id
    group by l.jurisdiction_id
  ) as j
  where public.discovery_attorney_listable(p.id, j.jurisdiction_id)
);

-- ---------------------------------------------------------------------------
-- The attorney's command and read.
-- ---------------------------------------------------------------------------

-- Goes live or pauses the listing of the caller's own approved Attorney Profile, from a session verified with a
-- second factor (aal2) only. go_live only when every requirement is met; pause only while live. Outcomes: live,
-- paused (changed now, with one audit event), unchanged (already so, or nothing to pause; nothing written), not_ready,
-- invalid, denied (aal1, no session, no active User, or a profile that is not approved).
create function public.attorney_set_marketplace_listing(p_action text)
returns text
language plpgsql
volatile
security definer
set search_path = pg_catalog, pg_temp
set lock_timeout = '3s'
as $function$
declare
  v_profile public.attorney_profiles;
  v_before text;
  v_after text;
  v_ready boolean;
  v_time timestamptz;
begin
  if p_action is null or p_action not in ('go_live', 'pause') then
    return 'invalid';
  end if;
  v_profile := public.lock_current_attorney_profile(true);
  if v_profile.id is null or v_profile.profile_state <> 'approved' then
    return 'denied';
  end if;
  select m.listing_state into v_before
  from public.attorney_marketplace_listings as m
  where m.attorney_id = v_profile.id
  for update;
  v_after := case p_action when 'go_live' then 'live' else 'paused' end;
  if v_before is not distinct from v_after
     or (p_action = 'pause' and v_before is null) then
    return 'unchanged';
  end if;
  if p_action = 'go_live' then
    select r.ready into v_ready
    from public.attorney_marketplace_requirements(v_profile.id) as r;
    if v_ready is not true then
      return 'not_ready';
    end if;
  end if;
  v_time := clock_timestamp();
  insert into public.attorney_marketplace_listings as m (attorney_id, listing_state, changed_at, created_at)
  values (v_profile.id, v_after, v_time, v_time)
  on conflict (attorney_id) do update
  set listing_state = excluded.listing_state,
      changed_at = excluded.changed_at;
  insert into public.audit_events (
    actor_user_id, actor_type, action_code, resource_type, resource_id,
    before_snapshot, after_snapshot, reason_code, policy_references,
    jurisdiction_id, occurred_at
  ) values (
    v_profile.user_id, 'attorney', 'attorney_marketplace_listing_changed',
    'attorney_profile', v_profile.id,
    jsonb_build_object('listing_state', v_before),
    jsonb_build_object('listing_state', v_after),
    null, null, null, v_time
  );
  return v_after;
end;
$function$;

-- The caller's own activation state and each requirement of going live: not_live (never gone live), live or paused,
-- with the instant it last changed; the profile's stage; the requirements (attorney_marketplace_requirements); and the
-- jurisdictions where the attorney is listed now. The caller's own active applicant, under-review or approved
-- Attorney Profile only, under the preparation scope's assurance (aal2, or aal1 for a never-enrolled account).
create function public.attorney_marketplace_activation()
returns table (
  listing_state text,
  listing_changed_at timestamptz,
  profile_state text,
  two_step_enrolled boolean,
  name_presentable boolean,
  listable_jurisdictions uuid[],
  listed_jurisdictions uuid[],
  current_offers integer,
  weekly_rules integer,
  ready boolean
)
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $function$
  with me as (
    select p.id, p.profile_state
    from public.attorney_profiles as p
    join public.users as u on u.id = p.user_id
    where u.auth_user_id = auth.uid()
      and u.account_state = 'active'
      and p.profile_state in ('applicant', 'under_review', 'approved')
      and public.attorney_assurance_met('preparation') is true
  )
  select
    coalesce(m.listing_state, 'not_live'),
    m.changed_at,
    me.profile_state,
    r.two_step_enrolled,
    r.name_presentable,
    r.listable_jurisdictions,
    array(
      select j.id
      from unnest(r.listable_jurisdictions) as j(id)
      where public.discovery_attorney_listed(me.id, j.id)
      order by j.id
    ),
    r.current_offers,
    r.weekly_rules,
    r.ready
  from me
  cross join lateral public.attorney_marketplace_requirements(me.id) as r
  left join public.attorney_marketplace_listings as m on m.attorney_id = me.id;
$function$;

-- ---------------------------------------------------------------------------
-- The staff reads.
-- ---------------------------------------------------------------------------

-- The activation state of up to 100 given Attorney Profiles (never the caller's own): not_live, live or paused, with
-- the instant it last changed. A global manage_attorney_verification grant at aal2 only; writes nothing.
create function public.staff_attorney_marketplace_listings(p_attorney_ids uuid[])
returns table (
  attorney_id uuid,
  listing_state text,
  listing_changed_at timestamptz
)
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $function$
  select p.id, coalesce(m.listing_state, 'not_live'), m.changed_at
  from public.attorney_profiles as p
  join public.users as u on u.id = p.user_id
  left join public.attorney_marketplace_listings as m on m.attorney_id = p.id
  where p_attorney_ids is not null
    and cardinality(p_attorney_ids) between 1 and 100
    and p.id = any (p_attorney_ids)
    and u.auth_user_id is distinct from auth.uid()
    and public.current_session_aal2() is true
    and public.has_manage_attorney_verification_scope(null, false)
  order by p.id;
$function$;

-- The approved Attorney Profiles listed in no jurisdiction now (never the caller's own), optionally only those whose
-- display name contains the given text (1 to 80 characters, compared without regard to case), most recently changed
-- first, at most 501 (more than 500 is for the caller to treat as unavailable): each with its display name, its last
-- change and its activation state. A global manage_attorney_verification grant at aal2 only; writes nothing.
create function public.staff_approved_unlisted_attorneys(p_name text)
returns table (
  attorney_id uuid,
  display_name text,
  updated_at timestamptz,
  listing_state text
)
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $function$
  select p.id, p.display_name, p.updated_at, coalesce(m.listing_state, 'not_live')
  from public.attorney_profiles as p
  join public.users as u on u.id = p.user_id
  left join public.attorney_marketplace_listings as m on m.attorney_id = p.id
  where p.profile_state = 'approved'
    and u.auth_user_id is distinct from auth.uid()
    and public.current_session_aal2() is true
    and public.has_manage_attorney_verification_scope(null, false)
    and (p_name is null
         or (char_length(p_name) between 1 and 80
             and strpos(lower(coalesce(p.display_name, '')), lower(p_name)) > 0))
    and not exists (
      select 1
      from (
        select l.jurisdiction_id
        from public.licenses as l
        where l.attorney_id = p.id
        group by l.jurisdiction_id
      ) as j
      where public.discovery_attorney_listed(p.id, j.jurisdiction_id)
    )
  order by p.updated_at desc, p.id
  limit 501;
$function$;

-- ---------------------------------------------------------------------------
-- Privileges and comments of the added objects.
-- ---------------------------------------------------------------------------

revoke all on function public.attorney_marketplace_listing_guard()
  from public, anon, authenticated, service_role;
revoke all on function public.attorney_marketplace_live(uuid)
  from public, anon, authenticated, service_role;
revoke all on function public.discovery_attorney_listable(uuid, uuid)
  from public, anon, authenticated, service_role;
revoke all on function public.attorney_marketplace_requirements(uuid)
  from public, anon, authenticated, service_role;
revoke all on function public.attorney_set_marketplace_listing(text)
  from public, anon, authenticated, service_role;
grant execute on function public.attorney_set_marketplace_listing(text) to authenticated;
revoke all on function public.attorney_marketplace_activation()
  from public, anon, authenticated, service_role;
grant execute on function public.attorney_marketplace_activation() to authenticated;
revoke all on function public.staff_attorney_marketplace_listings(uuid[])
  from public, anon, authenticated, service_role;
grant execute on function public.staff_attorney_marketplace_listings(uuid[]) to authenticated;
revoke all on function public.staff_approved_unlisted_attorneys(text)
  from public, anon, authenticated, service_role;
grant execute on function public.staff_approved_unlisted_attorneys(text) to authenticated;

comment on table public.attorney_marketplace_listings is
  'DEV-001 release 6 (pass 18a, owner decision register row 38): the attorney''s own marketplace activation per Attorney Profile: live (gone live) or paused, with the instant it last changed; no row means never gone live. Written by attorney_set_marketplace_listing (and the migration''s backfill of the attorneys listed then); never deleted; no API role privilege. Listing requires live in addition to every other condition.';
comment on function public.attorney_marketplace_listing_guard() is
  'DEV-001 release 6 (pass 18a; trigger, every role): attorney_marketplace_listings rows are never deleted or truncated and keep their attorney and creation instant.';
comment on function public.attorney_marketplace_live(uuid) is
  'DEV-001 release 6 (pass 18a; internal): whether the attorney has gone live and not paused. Executable by no API role.';
comment on function public.discovery_attorney_listable(uuid, uuid) is
  'DEV-001 release 6 (pass 18a; internal): the listing rule of discovery_attorney_listed as of 20261213010000, without going live: whether the attorney would be listed in the jurisdiction now but for going live. Executable by no API role.';
comment on function public.attorney_marketplace_requirements(uuid) is
  'DEV-001 release 6 (pass 18a; internal): each requirement of going live for one attorney (recorded second factor, presentable name, jurisdictions listable but for going live, current offers, active weekly availability rules) and whether all are met with an approved profile and an active account. Executable by no API role.';
comment on function public.attorney_set_marketplace_listing(text) is
  'DEV-001 release 6 (pass 18a, owner decision register row 38): go_live or pause the caller''s own approved Attorney Profile''s listing, from an aal2 session only; go_live only when every requirement is met (attorney_marketplace_requirements); audited. Outcomes: live, paused, unchanged, not_ready, invalid, denied. Takes no identity argument.';
comment on function public.attorney_marketplace_activation() is
  'DEV-001 release 6 (pass 18a): the caller''s own activation state (not_live, live, paused) and each requirement of going live, with the jurisdictions listed now; the caller''s own active applicant, under-review or approved Attorney Profile under the preparation scope''s assurance. Writes nothing.';
comment on function public.staff_attorney_marketplace_listings(uuid[]) is
  'DEV-001 release 6 (pass 18a): the activation state (not_live, live, paused) of 1 to 100 given Attorney Profiles, never the caller''s own; a global manage_attorney_verification grant at aal2 only; writes nothing.';
comment on function public.staff_approved_unlisted_attorneys(text) is
  'DEV-001 release 6 (pass 18a): the approved Attorney Profiles listed in no jurisdiction now (never the caller''s own), optionally by display-name text, most recently changed first, at most 501, with their activation state; a global manage_attorney_verification grant at aal2 only; writes nothing.';

-- ---------------------------------------------------------------------------
-- Listing and requests: only once the attorney has gone live.
-- ---------------------------------------------------------------------------

-- discovery_attorney_listed (latest: 20261213010000).
create or replace function public.discovery_attorney_listed(p_attorney uuid, p_jurisdiction uuid)
returns boolean
language sql
stable
security invoker
set search_path = pg_catalog, pg_temp
as $function$
  select p_attorney is not null
    and p_jurisdiction is not null
    -- DEV-001 release 5: a jurisdiction on the waitlist, restricted or suspended lists nobody.
    and not public.jurisdiction_marketplace_closed(p_jurisdiction)
    and exists (
      select 1
      from (
        select p.id, p.display_name
        from public.attorney_profiles as p
        join public.users as u on u.id = p.user_id
        where p.profile_state = 'approved'
          and u.account_state = 'active'
          -- DEV-001 release 6 (DEC-20261201-MFA-ACTIVATION): listed only with a recorded second factor.
          and u.mfa_enrolled_at is not null
          -- DEV-001 release 6 (pass 18a, owner decision register row 38): listed only once the attorney has gone live.
          and public.attorney_marketplace_live(p.id)
          and exists (
            select 1 from public.licenses as l
            where l.attorney_id = p.id and l.jurisdiction_id = p_jurisdiction
          )
        order by p.id
        limit 500
      ) as c
      where c.id = p_attorney
        and public.discovery_presentable_text(c.display_name) is not null
        and (public.eligibility_assessment(c.id, p_jurisdiction, null, clock_timestamp()) ->> 'result')
            = 'eligible'
    );
$function$;

-- discovery_jurisdiction_listed (latest: 20261213010000).
create or replace function public.discovery_jurisdiction_listed(p_jurisdiction uuid)
returns boolean
language sql
stable
security invoker
set search_path = pg_catalog, pg_temp
as $function$
  -- MVP-001 S11 (MB section 22): a jurisdiction on the waitlist is never listed.
  -- DEV-001 release 5: nor a restricted or suspended one.
  select not public.jurisdiction_marketplace_closed(p_jurisdiction) and exists (
    select 1
    from (
      select p.id, p.display_name
      from public.attorney_profiles as p
      join public.users as u on u.id = p.user_id
      where p.profile_state = 'approved'
        and u.account_state = 'active'
        -- DEV-001 release 6 (DEC-20261201-MFA-ACTIVATION): listed only with a recorded second factor.
        and u.mfa_enrolled_at is not null
        -- DEV-001 release 6 (pass 18a, owner decision register row 38): listed only once the attorney has gone live.
        and public.attorney_marketplace_live(p.id)
        and exists (
          select 1 from public.licenses as l
          where l.attorney_id = p.id and l.jurisdiction_id = p_jurisdiction
        )
      order by p.id
      limit 500
    ) as c
    where public.discovery_presentable_text(c.display_name) is not null
      and (public.eligibility_assessment(c.id, p_jurisdiction, null, clock_timestamp()) ->> 'result')
          = 'eligible'
  );
$function$;

-- discovery_presented_set_filtered (latest: 20261213010000).
create or replace function public.discovery_presented_set_filtered(
  p_jurisdiction uuid,
  p_practice_area uuid,
  p_availability text,
  p_referral uuid,
  p_modality text,
  p_duration_minutes integer,
  p_max_listed_price_minor bigint
)
returns table (
  attorney_id uuid,
  display_name text,
  headline text,
  years_experience smallint,
  presentable boolean,
  passes_practice_area boolean,
  available_now boolean,
  has_scheduled_availability boolean,
  passes_availability boolean,
  passes_offer boolean,
  display_position integer
)
language plpgsql
stable
security invoker
set search_path = pg_catalog, pg_temp
as $function$
#variable_conflict use_column
declare
  v_now timestamptz := clock_timestamp();
  -- DEV-001 pass 6: the client's offer refinements and the policies they are read against.
  v_refined boolean := num_nonnulls(p_modality, p_duration_minutes, p_max_listed_price_minor) > 0;
  v_platform jsonb;
  v_currency text;
begin
  -- DEV-001 pass 6: a malformed refinement presents nobody.
  if (p_modality is not null and p_modality collate "C" !~ '^[a-z][a-z0-9_]{1,31}$')
     or (p_duration_minutes is not null and p_duration_minutes not between 1 and 1440)
     or (p_max_listed_price_minor is not null
         and p_max_listed_price_minor not between 1 and 1000000000000) then
    return;
  end if;
  -- DEV-001 pass 6: a refinement is read against the selected platform and jurisdiction fee policies; without
  -- both, or for a modality or duration the platform does not permit, nobody is presented (never broadened).
  -- DEV-001 release 6 (pass 17b2): both are read for every call (the bookable start reads them too).
  select x.parameters into v_platform
  from public.pricing_platform_policy(v_now) as x
  where x.outcome = 'selected';
  select f.parameters ->> 'currency_code' into v_currency
  from public.pricing_fee_policy(p_jurisdiction, v_now) as f
  where f.outcome = 'selected';
  if v_refined then
    if v_platform is null
       or v_currency is null
       or (p_modality is not null and not ((v_platform -> 'permitted_modalities') ? p_modality))
       or (p_duration_minutes is not null
           and not ((v_platform -> 'permitted_durations_minutes') @> to_jsonb(p_duration_minutes))) then
      return;
    end if;
  end if;
  -- MVP-001 S11 (MB section 22): a jurisdiction on the waitlist presents nobody.
  -- DEV-001 release 5: nor a restricted or suspended one.
  if p_jurisdiction is null
     or public.jurisdiction_marketplace_closed(p_jurisdiction)
     or p_availability is null
     or p_availability not in ('any', 'instant', 'scheduled')
     or (p_practice_area is not null
         and not exists (
           select 1 from public.practice_areas as a where a.id = p_practice_area and a.active
         )) then
    return;
  end if;
  return query
  with candidates as (
    select p.id, p.display_name, p.headline, p.years_experience
    from public.attorney_profiles as p
    join public.users as u on u.id = p.user_id
    where p.profile_state = 'approved'
      and u.account_state = 'active'
      -- DEV-001 release 6 (DEC-20261201-MFA-ACTIVATION): listed only with a recorded second factor.
      and u.mfa_enrolled_at is not null
      -- DEV-001 release 6 (pass 18a, owner decision register row 38): listed only once the attorney has gone live.
      and public.attorney_marketplace_live(p.id)
      and exists (
        select 1 from public.licenses as l
        where l.attorney_id = p.id and l.jurisdiction_id = p_jurisdiction
      )
    order by p.id
    limit 500
  ),
  eligible as (
    select c.*
    from candidates as c
    where case
      when p_referral is null then
        (public.eligibility_assessment(c.id, p_jurisdiction, null, v_now) ->> 'result') = 'eligible'
      else exists (
        select 1 from public.referral_eligible_pool_entries as e
        where e.referral_id = p_referral and e.attorney_id = c.id
      )
    end
  ),
  flagged as (
    select
      e.id,
      e.display_name,
      e.headline,
      e.years_experience,
      public.discovery_presentable_text(e.display_name) is not null as presentable,
      (p_practice_area is null
       or (public.practice_area_membership_current(e.id, p_jurisdiction, p_practice_area, v_now)
           and (public.eligibility_assessment(e.id, p_jurisdiction, p_practice_area, v_now) ->> 'result')
               = 'eligible')) as passes_practice_area,
      public.discovery_available_now(e.id) as available_now,
      -- DEV-001 release 6 (pass 17b2): a bookable start in the horizon (not an offered window).
      public.booking_first_start(e.id, p_jurisdiction, v_platform, v_currency, v_now) is not null as has_scheduled,
      (not v_refined
       or public.discovery_offer_passes(
            e.id, p_jurisdiction, v_currency, v_platform,
            p_modality, p_duration_minutes, p_max_listed_price_minor, v_now
          )) as passes_offer
    from eligible as e
  ),
  judged as (
    select
      f.*,
      (p_availability = 'any'
       or (p_availability = 'instant' and f.available_now)
       or (p_availability = 'scheduled' and f.has_scheduled)) as passes_availability
    from flagged as f
  ),
  ordered as (
    select
      j.id,
      row_number() over (
        order by lower(j.display_name) collate "C", j.display_name collate "C", j.id
      )::integer as position
    from judged as j
    where j.presentable and j.passes_practice_area and j.passes_availability and j.passes_offer
  )
  select
    j.id,
    j.display_name,
    j.headline,
    j.years_experience,
    j.presentable,
    j.passes_practice_area,
    j.available_now,
    j.has_scheduled,
    j.passes_availability,
    j.passes_offer,
    o.position
  from judged as j
  left join ordered as o on o.id = j.id
  order by o.position nulls last, j.id;
end;
$function$;

-- public_attorney_profile (latest: 20261213010000).
create or replace function public.public_attorney_profile(p_attorney_id uuid, p_jurisdiction_id uuid)
returns table (
  attorney_id uuid,
  display_name text,
  headline text,
  bio text,
  years_experience smallint,
  jurisdictions jsonb,
  practice_areas text[],
  available_now boolean,
  upcoming_windows jsonb
)
language plpgsql
stable
security definer
set search_path = pg_catalog, pg_temp
as $function$
#variable_conflict use_column
declare
  v_profile public.attorney_profiles;
  v_listed jsonb;
  v_areas text[];
  v_windows jsonb := '[]'::jsonb;
begin
  if p_attorney_id is null then
    return;
  end if;
  select p.* into v_profile
  from public.attorney_profiles as p
  join public.users as u on u.id = p.user_id
  where p.id = p_attorney_id
    and p.profile_state = 'approved'
    and u.account_state = 'active'
    -- DEV-001 release 6 (DEC-20261201-MFA-ACTIVATION): listed only with a recorded second factor.
    and u.mfa_enrolled_at is not null
    -- DEV-001 release 6 (pass 18a, owner decision register row 38): listed only once the attorney has gone live.
    and public.attorney_marketplace_live(p.id);
  if not found or public.discovery_presentable_text(v_profile.display_name) is null then
    return;
  end if;
  select coalesce(
           jsonb_agg(jsonb_build_object('id', x.id, 'code', x.code, 'name', x.name)
                     order by x.name collate "C", x.code collate "C"),
           '[]'::jsonb)
  into v_listed
  from (
    select j.id, j.code, j.name
    from public.jurisdictions as j
    -- MVP-001 S11 (MB section 22): a jurisdiction on the waitlist is never listed.
    -- DEV-001 release 5: nor a restricted or suspended one.
    where not public.jurisdiction_marketplace_closed(j.id)
      and exists (
        select 1 from public.licenses as l
        where l.attorney_id = p_attorney_id and l.jurisdiction_id = j.id
      )
      and (public.eligibility_assessment(p_attorney_id, j.id, null, clock_timestamp()) ->> 'result')
          = 'eligible'
    order by j.name collate "C", j.code collate "C"
    limit 20
  ) as x;
  if jsonb_array_length(v_listed) = 0
     or (p_jurisdiction_id is not null
         and not exists (
           select 1 from jsonb_array_elements(v_listed) as e
           where e ->> 'id' = p_jurisdiction_id::text
         )) then
    return;
  end if;
  if p_jurisdiction_id is not null then
    v_areas := public.discovery_practice_area_names(p_attorney_id, p_jurisdiction_id);
    select coalesce(
             jsonb_agg(jsonb_build_object('starts_at', w.window_start, 'ends_at', w.window_end)
                       order by w.window_start),
             '[]'::jsonb)
    into v_windows
    from public.scheduling_offered_windows(p_attorney_id, p_jurisdiction_id, 5) as w;
  else
    select coalesce(array_agg(distinct n.name order by n.name), array[]::text[])
    into v_areas
    from jsonb_array_elements(v_listed) as e
    cross join lateral unnest(
      public.discovery_practice_area_names(p_attorney_id, (e ->> 'id')::uuid)
    ) as n(name);
  end if;
  return query select
    v_profile.id,
    v_profile.display_name,
    public.discovery_presentable_text(v_profile.headline),
    public.discovery_presentable_text(v_profile.bio),
    v_profile.years_experience,
    v_listed,
    v_areas,
    public.discovery_available_now(v_profile.id),
    v_windows;
end;
$function$;

-- request_create (latest: 20261213010000).
create or replace function public.request_create(
  p_referral_id uuid,
  p_path text,
  p_modality text,
  p_duration_minutes integer,
  p_slot_start timestamptz,
  p_client_message text
)
returns table (outcome text, request_id uuid, problem text)
language plpgsql
volatile
security definer
set search_path = pg_catalog, pg_temp
set lock_timeout = '3s'
as $function$
#variable_conflict use_column
declare
  v_user uuid;
  v_client uuid;
  v_intake uuid;
  v_state text;
  v_referral public.referrals;
  v_path text;
  v_area uuid;
  v_now timestamptz;
  v_refusal text;
  v_problem text;
  v_selection text;
  v_referral_policy uuid;
  v_limit record;
  v_window record;
  v_request uuid;
  v_evaluation uuid;
  v_area_evaluation uuid;
  v_result text;
  v_bookability uuid;
  v_bookability_result text;
  v_slot_end timestamptz;
  v_quote record;
  v_calculated timestamptz;
  v_fee uuid;
  v_hold_outcome text;
  v_hold uuid;
  v_hold_problem text;
  v_final_state text := 'created';
  v_policy_references jsonb;
  v_flow record;
begin
  if p_referral_id is null
     or p_path is null
     or p_path not in ('instant', 'scheduled')
     or p_modality is null
     or p_modality !~ '^[a-z][a-z0-9_]{1,31}$'
     or p_duration_minutes is null
     or p_duration_minutes not between 1 and 1440
     or (p_path = 'scheduled' and p_slot_start is null)
     or (p_path = 'instant' and p_slot_start is not null)
     or (p_client_message is not null and btrim(p_client_message) = '') then
    return query select 'invalid'::text, null::uuid, null::text;
    return;
  end if;
  -- Beyond the technical ceiling (PS-A1), longer than any configurable maximum.
  if p_client_message is not null and char_length(p_client_message) > 20000 then
    return query select 'message_too_long'::text, null::uuid, null::text;
    return;
  end if;
  select l.user_id, l.client_id into v_user, v_client from public.lock_current_client() as l;
  if v_client is null then
    return query select 'not_found'::text, null::uuid, null::text;
    return;
  end if;
  select r.intake_id into v_intake
  from public.referrals as r
  join public.intakes as i on i.id = r.intake_id
  where r.id = p_referral_id
    and i.client_id = v_client;
  if not found then
    return query select 'not_found'::text, null::uuid, null::text;
    return;
  end if;
  perform 1
  from public.intakes as i
  where i.id = v_intake
    and i.client_id = v_client
  for update;
  v_state := public.intake_expire_if_due(v_intake);
  if v_state is null or v_state not in ('submitted', 'active') then
    return query select 'intake_not_ready'::text, null::uuid, null::text;
    return;
  end if;
  select r.* into v_referral
  from public.referrals as r
  where r.id = p_referral_id
  for update;
  if exists (select 1 from public.consultation_requests as q where q.referral_id = p_referral_id) then
    return query select 'already_requested'::text, null::uuid, null::text;
    return;
  end if;
  if v_referral.outcome_code is not null or v_referral.attorney_id is null then
    return query select 'not_available'::text, null::uuid, 'referral_ended'::text;
    return;
  end if;
  -- DEV-001 release 5: no Request (scheduled or Talk Now) in a jurisdiction on the waitlist, restricted or suspended,
  -- read under a share lock on the jurisdiction so that a concurrent lifecycle change either waits for this Request or
  -- is seen here.
  perform 1
  from public.jurisdictions as j
  where j.id = v_referral.jurisdiction_id
  for share;
  if public.jurisdiction_marketplace_closed(v_referral.jurisdiction_id) then
    return query select 'not_available'::text, null::uuid, 'jurisdiction_closed'::text;
    return;
  end if;
  -- DEV-001 release 6 (DEC-20261201-MFA-ACTIVATION): no Request (scheduled or Talk Now) for an attorney whose
  -- account has not recorded a verified second factor: the directory never lists one, and the marker is never
  -- cleared, so this refuses only a Referral made otherwise.
  if not exists (
    select 1
    from public.attorney_profiles as p
    join public.users as u on u.id = p.user_id
    where p.id = v_referral.attorney_id
      and u.mfa_enrolled_at is not null
      -- DEV-001 release 6 (pass 18a, owner decision register row 38): nor for one who has not gone live or has paused their listing.
      and public.attorney_marketplace_live(p.id)
  ) then
    return query select 'not_available'::text, null::uuid, 'not_listed'::text;
    return;
  end if;
  v_path := public.request_referral_path(p_referral_id);
  if v_path is distinct from p_path then
    return query select 'invalid'::text, null::uuid, null::text;
    return;
  end if;
  select case
    when p.client_filter_context ->> 'practice_area_id'
         ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      then (p.client_filter_context ->> 'practice_area_id')::uuid
  end
  into v_area
  from public.referral_presentations as p
  where p.referral_id = p_referral_id
    and p.attorney_id = v_referral.attorney_id
  limit 1;
  -- The attorney's scheduling lock before any Request or Hold row (S4 lock order).
  perform public.scheduling_lock_attorney(v_referral.attorney_id);
  begin
    v_now := clock_timestamp();

    -- 1. The referral policy of the Referral's jurisdiction.
    select s.outcome, s.policy_version_id
    into v_selection, v_referral_policy
    from public.policy_select_version('referral', v_referral.jurisdiction_id, null, v_now) as s;
    if v_selection is distinct from 'selected' or v_referral_policy is null then
      v_refusal := 'policy_unavailable';
      raise exception 'request refused' using errcode = 'RS601';
    end if;

    -- 1a. The message limit of that referral policy (PS-A3 section 3.3), only when a message is given.
    if p_client_message is not null then
      select l.outcome, l.maximum_characters
      into v_limit
      from public.request_message_limit(v_referral_policy) as l;
      if v_limit.outcome = 'absent' then
        v_refusal := 'message_not_permitted';
        raise exception 'request refused' using errcode = 'RS601';
      end if;
      if v_limit.outcome is distinct from 'set' then
        v_refusal := 'policy_unavailable';
        raise exception 'request refused' using errcode = 'RS601';
      end if;
      if char_length(p_client_message) > v_limit.maximum_characters then
        v_refusal := 'message_too_long';
        raise exception 'request refused' using errcode = 'RS601';
      end if;
    end if;

    -- 2. The response window for the path.
    select w.outcome, w.policy_version_id, w.window_seconds
    into v_window
    from public.request_response_window(v_referral.jurisdiction_id, p_path, v_now) as w;
    if v_window.outcome is distinct from 'selected' then
      v_refusal := 'policy_unavailable';
      raise exception 'request refused' using errcode = 'RS601';
    end if;

    -- 3. The Request, with its duration and the client's message as given.
    insert into public.consultation_requests (
      intake_id, client_id, selected_attorney_id, referral_id, request_path,
      referral_policy_version_id, requested_modality, requested_duration_minutes, client_message,
      state, response_deadline_at
    ) values (
      v_intake, v_client, v_referral.attorney_id, p_referral_id, p_path,
      v_referral_policy, p_modality, p_duration_minutes, p_client_message,
      'created', clock_timestamp() + make_interval(secs => v_window.window_seconds)
    )
    returning id into v_request;

    -- 4. Fresh eligibility (jurisdiction context, and the filtered practice-area context).
    select d.evaluation_id, d.result
    into v_evaluation, v_result
    from public.eligibility_record_decision_point(
      v_referral.attorney_id, v_referral.jurisdiction_id, null, v_now
    ) as d;
    if v_result is distinct from 'eligible' then
      v_refusal := 'not_available';
      v_problem := 'not_eligible';
      raise exception 'request refused' using errcode = 'RS601';
    end if;
    if v_area is not null then
      select d.evaluation_id, d.result
      into v_area_evaluation, v_result
      from public.eligibility_record_decision_point(
        v_referral.attorney_id, v_referral.jurisdiction_id, v_area, v_now
      ) as d;
      if v_result is distinct from 'eligible' then
        v_refusal := 'not_available';
        v_problem := 'not_eligible';
        raise exception 'request refused' using errcode = 'RS601';
      end if;
      v_evaluation := v_area_evaluation;
    end if;

    -- 5. Fresh Bookability for the Request.
    if p_path = 'scheduled' then
      v_slot_end := p_slot_start + make_interval(mins => p_duration_minutes);
    end if;
    select b.result, b.evaluation_id
    into v_bookability_result, v_bookability
    from public.scheduling_evaluate_bookability(
      v_referral.attorney_id, v_evaluation, 'consultation_request', v_request,
      p_modality, p_slot_start, v_slot_end
    ) as b;
    if v_bookability_result is distinct from 'bookable' then
      v_refusal := 'not_available';
      select f ->> 'reason' into v_problem
      from public.bookability_evaluations as e
      cross join lateral jsonb_array_elements(e.constraint_results) with ordinality as x(f, n)
      where e.id = v_bookability
        and (f ->> 'passed') is distinct from 'true'
      order by x.n
      limit 1;
      v_problem := coalesce(v_problem, 'not_bookable');
      raise exception 'request refused' using errcode = 'RS601';
    end if;

    -- 6. The quote from the attorney's current offer and the Fee Calculation.
    select q.* into v_quote
    from public.pricing_quote(
      v_referral.attorney_id, v_referral.jurisdiction_id, p_modality, p_duration_minutes, v_now
    ) as q;
    if v_quote.outcome is distinct from 'priced' then
      v_refusal := coalesce(v_quote.outcome, 'policy_unavailable');
      raise exception 'request refused' using errcode = 'RS601';
    end if;
    v_calculated := clock_timestamp();
    insert into public.fee_calculations (
      consultation_request_id, fee_policy_version_id, attorney_listed_price_minor,
      platform_fee_minor, client_fee_minor, tax_or_other_required_fee_minor,
      total_client_amount_minor, currency_code, quote_valid_until, calculated_at,
      supersedes_fee_calculation_id, calculation_snapshot
    ) values (
      v_request, v_quote.fee_policy_version_id, v_quote.attorney_listed_price_minor,
      v_quote.platform_fee_minor, v_quote.client_fee_minor, v_quote.tax_or_other_required_fee_minor,
      v_quote.total_client_amount_minor, v_quote.currency_code,
      v_calculated + make_interval(secs => v_quote.quote_validity_seconds), v_calculated,
      null, v_quote.calculation_snapshot
    )
    returning id into v_fee;

    -- 7. Scheduled: the Hold (exactly the offer's duration), then slot_held.
    if p_path = 'scheduled' then
      select a.outcome, a.hold_id, a.problem
      into v_hold_outcome, v_hold, v_hold_problem
      from public.scheduling_acquire_hold(v_request, p_slot_start, v_slot_end) as a;
      if v_hold_outcome is distinct from 'held' then
        v_refusal := case
          when v_hold_outcome in ('not_available', 'cap_reached', 'too_late', 'policy_unavailable')
            then v_hold_outcome
          else 'not_available'
        end;
        v_problem := v_hold_problem;
        raise exception 'request refused' using errcode = 'RS601';
      end if;
      update public.consultation_requests as r
      set state = 'slot_held'
      where r.id = v_request;
      v_final_state := 'slot_held';
    end if;

    -- 7a. MVP-001 S7 (G-3 seam): when the payment_flow policy selected for the Referral's jurisdiction and its
    -- single active Regulatory Mode authorizes the scheduled path at the attorney's acceptance (no authorization
    -- before the decision), the scheduled Request moves slot_held -> awaiting_attorney now (DM section 9). Anything
    -- else (no selectable flow, authorization before the decision, the instant path) leaves the state as it is.
    if p_path = 'scheduled' then
      select f.* into v_flow
      from public.payment_flow_for_path(v_referral.jurisdiction_id, 'scheduled', v_now) as f;
      if v_flow.outcome = 'selected' and v_flow.authorization_timing = 'at_attorney_acceptance' then
        update public.consultation_requests as r
        set state = 'awaiting_attorney'
        where r.id = v_request;
        v_final_state := 'awaiting_attorney';
      end if;
    end if;

    -- 8. One audit event.
    select case when jsonb_typeof(e.policy_references) = 'array' then e.policy_references else '[]'::jsonb end
    into v_policy_references
    from public.eligibility_evaluations as e
    where e.id = v_evaluation;
    v_policy_references := coalesce(v_policy_references, '[]'::jsonb) || jsonb_build_array(
      jsonb_build_object('policy_type_code', 'referral', 'policy_version_id', v_referral_policy),
      jsonb_build_object('policy_type_code', 'fee', 'policy_version_id', v_quote.fee_policy_version_id),
      jsonb_build_object(
        'policy_type_code', 'fee',
        'policy_version_id', v_quote.calculation_snapshot -> 'inputs' -> 'platform_fee_policy_version_id'
      ),
      jsonb_build_object('policy_type_code', 'scheduling', 'policy_version_id', v_window.policy_version_id)
    );
    if v_final_state = 'awaiting_attorney' then
      v_policy_references := v_policy_references || jsonb_build_array(
        jsonb_build_object('policy_type_code', 'payment_flow', 'policy_version_id', v_flow.policy_version_id)
      );
    end if;
    insert into public.audit_events (
      actor_user_id, actor_type, action_code, resource_type, resource_id,
      before_snapshot, after_snapshot, reason_code, policy_references,
      jurisdiction_id, occurred_at
    ) values (
      v_user, 'client', 'consultation_request.created', 'consultation_request', v_request,
      null,
      jsonb_build_object(
        'referral_id', p_referral_id,
        'intake_id', v_intake,
        'attorney_id', v_referral.attorney_id,
        'request_path', p_path,
        'requested_modality', p_modality,
        'duration_minutes', p_duration_minutes,
        'state', v_final_state,
        'eligibility_evaluation_id', v_evaluation,
        'bookability_evaluation_id', v_bookability,
        'fee_calculation_id', v_fee,
        'offer_id', v_quote.calculation_snapshot -> 'inputs' -> 'offer' -> 'id',
        'hold_id', v_hold,
        'attorney_listed_price_minor', v_quote.attorney_listed_price_minor,
        'platform_fee_minor', v_quote.platform_fee_minor,
        'client_fee_minor', v_quote.client_fee_minor,
        'tax_or_other_required_fee_minor', v_quote.tax_or_other_required_fee_minor,
        'total_client_amount_minor', v_quote.total_client_amount_minor,
        'currency_code', v_quote.currency_code,
        'quote_valid_until', v_calculated + make_interval(secs => v_quote.quote_validity_seconds)
      ),
      null, v_policy_references, v_referral.jurisdiction_id, clock_timestamp()
    );
  exception
    when sqlstate 'RS601' then
      return query select v_refusal, null::uuid, v_problem;
      return;
    when unique_violation then
      return query select 'already_requested'::text, null::uuid, null::text;
      return;
    when foreign_key_violation then
      return query select 'not_available'::text, null::uuid, null::text;
      return;
  end;
  return query select 'created'::text, v_request, null::text;
end;
$function$;

-- ---------------------------------------------------------------------------
-- The replaced functions' comments, restated: each existing comment with its DEV-001 release 6 (pass 18a)
-- sentence.
-- ---------------------------------------------------------------------------

comment on function public.discovery_attorney_listed(uuid,uuid) is
  'DEV-001 (internal): whether the attorney is listed in the jurisdiction now (the jurisdiction not on the waitlist, restricted or suspended (release 5); among the first 500 candidates by profile id; presentable display name; eligible now). DEV-001 release 6 (DEC-20261201-MFA-ACTIVATION): only an attorney whose account has recorded a verified second factor (users.mfa_enrolled_at, written once) is listed or may be requested. DEV-001 release 6 (pass 18a, owner decision register row 38): only an attorney who has gone live (attorney_marketplace_listings live: the attorney''s own Go live once every requirement is met, until they pause it) is listed or may be requested; the listing is account and profile state, never the attorney''s session.';

comment on function public.discovery_jurisdiction_listed(uuid) is
  'MVP-001 S5 (internal): whether any attorney is listed in the jurisdiction now. DEV-001 release 6 (DEC-20261201-MFA-ACTIVATION): only an attorney whose account has recorded a verified second factor (users.mfa_enrolled_at, written once) is listed or may be requested. DEV-001 release 6 (pass 18a, owner decision register row 38): only an attorney who has gone live (attorney_marketplace_listings live: the attorney''s own Go live once every requirement is met, until they pause it) is listed or may be requested; the listing is account and profile state, never the attorney''s session.';

comment on function public.discovery_presented_set_filtered(uuid,uuid,text,uuid,text,integer,bigint) is
  'DEV-001 (internal): discovery_presented_set with the client''s offer refinements (modality, duration, listed-price ceiling): filter attribution with passes_offer and display positions (order display_name_then_id among the survivors); a malformed or unpermitted refinement or a missing platform or fee policy presents nobody. DEV-001 release 6: has_scheduled_availability (and the scheduled filter) is a bookable start in the horizon (booking_first_start). Persists nothing. DEV-001 release 6 (DEC-20261201-MFA-ACTIVATION): only an attorney whose account has recorded a verified second factor (users.mfa_enrolled_at, written once) is listed or may be requested. DEV-001 release 6 (pass 18a, owner decision register row 38): only an attorney who has gone live (attorney_marketplace_listings live: the attorney''s own Go live once every requirement is met, until they pause it) is listed or may be requested; the listing is account and profile state, never the attorney''s session.';

comment on function public.public_attorney_profile(uuid,uuid) is
  'MVP-001 S5 (public): one listed attorney''s allowlisted public profile with listed jurisdictions, practice areas, Available Now and up to 5 offered windows; an unlisted and an unknown id answer identically (no row). Persists nothing. DEV-001 release 6 (DEC-20261201-MFA-ACTIVATION): only an attorney whose account has recorded a verified second factor (users.mfa_enrolled_at, written once) is listed or may be requested. DEV-001 release 6 (pass 18a, owner decision register row 38): only an attorney who has gone live (attorney_marketplace_listings live: the attorney''s own Go live once every requirement is met, until they pause it) is listed or may be requested; the listing is account and profile state, never the attorney''s session.';

comment on function public.request_create(uuid,text,text,integer,timestamp with time zone,text) is
  'MVP-001 S6: the client''s Consultation Request from one of their own Referrals, with fresh eligibility and Bookability, the immutable Fee Calculation from the attorney''s current offer and the Fee Policies, the recorded duration and optional message (PS-A3), the Hold for a scheduled Request, and one audit event; any refusal leaves nothing. Outcomes: created, invalid, not_found, intake_not_ready, already_requested, not_available, price_unavailable, price_not_permitted, duration_not_permitted, modality_not_permitted, policy_unavailable, message_not_permitted, message_too_long, cap_reached, too_late. DEV-001 release 6 (DEC-20261201-MFA-ACTIVATION): only an attorney whose account has recorded a verified second factor (users.mfa_enrolled_at, written once) is listed or may be requested. DEV-001 release 6 (pass 18a, owner decision register row 38): only an attorney who has gone live (attorney_marketplace_listings live: the attorney''s own Go live once every requirement is met, until they pause it) is listed or may be requested; the listing is account and profile state, never the attorney''s session.';
