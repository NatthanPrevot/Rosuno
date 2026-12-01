-- DEV-001 engineering program (WI-P2-DEV-001-ENGINEERING-PROGRAM, DEC-20261125-DEV-001-ENGINEERING-PROGRAM): the
-- attorney's own listing readiness, for the attorney workspace (release 4: "approved attorneys can activate Talk Now
-- but do not appear on the platform").
--
-- An approved attorney is listed in a jurisdiction only when discovery_attorney_listed (20261204010000) says so: the
-- jurisdiction is not on the waitlist, the approved profile of an active User holds a licence row there, its display
-- name is presentable and the live eligibility engine (eligibility_assessment) answers eligible. Until now the
-- attorney could see only the recorded eligibility determinations, which listing does not use, so an attorney whose
-- licence had no qualifying reported status was told nothing about why the profile was not shown.
--
-- Added: public.attorney_listing_readiness() (authenticated only; language sql, stable, security definer, the pinned
-- search_path pg_catalog, pg_temp; no argument). For the caller's own Attorney Profile, one row per jurisdiction where
-- the profile holds a licence row (at most 20, by jurisdiction name then id):
-- - waitlist: the jurisdiction is on the waitlist;
-- - listed: discovery_attorney_listed now (exactly the directory's own rule);
-- - name_presentable: the display name passes discovery_presentable_text (a listing requirement);
-- - assessment: the live jurisdiction-context eligibility result (eligible, not_eligible, undetermined, or
--   unverifiable when the engine cannot read the facts);
-- - factors: each live factor with its outcome and reason code, and each record's id, outcome and reason code (the
--   caller's own licence, insurance and discipline records, which its own row policies already let it read); never
--   the policy's values, version, label or evidence ids;
-- - practice_areas: each of the caller's own memberships there (at most 50, by practice area id) with its status and
--   whether the directory's practice-area filter would show the profile for it now (listed, the membership current,
--   and the live practice-area-context result eligible);
-- - public_offers: how many of the caller's own current offers a visitor would see there (public_attorney_offers'
--   own rule without its listing check: the fee policy's currency, a permitted modality and duration, priced at its
--   listed price; at most 100);
-- - offered_window: whether scheduling_offered_windows offers at least one window there.
-- - Authorization: an active User and that User's own Attorney Profile in the applicant, under_review or approved
--   stage, at aal2 (the stepped-up session every attorney workspace page requires). An unknown caller, a User that is
--   not active, a suspended or removed profile, an aal1 session, a client, staff, and anon or service_role (no
--   EXECUTE) get nothing. No argument names a record, so a guessed identifier can never name someone else's.
--
-- No relation, column, constraint, index, trigger, policy, type, policy type, capability code, seed or default is
-- added or changed, and no existing function is replaced, dropped or altered; attorney_set_instant_intent is unchanged.
--
-- Rollback is forward-only: a separately authorized corrective migration may drop the function; it writes nothing.

create function public.attorney_listing_readiness()
returns table (
  jurisdiction_id uuid,
  waitlist boolean,
  listed boolean,
  name_presentable boolean,
  assessment text,
  factors jsonb,
  practice_areas jsonb,
  public_offers integer,
  offered_window boolean
)
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $function$
  with me as (
    select p.id, p.display_name
    from public.attorney_profiles as p
    join public.users as u on u.id = p.user_id
    where u.auth_user_id = auth.uid()
      and u.account_state = 'active'
      and p.profile_state in ('applicant', 'under_review', 'approved')
      and public.current_session_aal2() is true
  ),
  licensed as (
    select
      me.id as attorney_id,
      me.display_name,
      j.id as jurisdiction_id,
      j.name as jurisdiction_name,
      j.lifecycle_state
    from me
    join public.jurisdictions as j
      on j.id in (
        select l.jurisdiction_id from public.licenses as l where l.attorney_id = me.id
      )
    order by j.name collate "C", j.id
    limit 20
  ),
  assessed as materialized (
    select
      x.attorney_id,
      x.display_name,
      x.jurisdiction_id,
      x.jurisdiction_name,
      x.lifecycle_state,
      public.eligibility_assessment(x.attorney_id, x.jurisdiction_id, null, clock_timestamp()) as result,
      public.discovery_attorney_listed(x.attorney_id, x.jurisdiction_id) as listed
    from licensed as x
  )
  select
    s.jurisdiction_id,
    s.lifecycle_state = 'waitlist',
    s.listed,
    public.discovery_presentable_text(s.display_name) is not null,
    case
      when (s.result ->> 'verifiable') = 'true' then s.result ->> 'result'
      else 'unverifiable'
    end,
    coalesce(
      (
        select jsonb_agg(
          jsonb_build_object(
            'factor', f.value ->> 'factor',
            'outcome', f.value ->> 'outcome',
            'reason', f.value ->> 'reason',
            'records', coalesce(
              (
                select jsonb_agg(
                  jsonb_build_object(
                    'id', r.value ->> 'id',
                    'outcome', r.value ->> 'outcome',
                    'reason', r.value ->> 'reason'
                  )
                  order by r.ordinality
                )
                from jsonb_array_elements(
                  case
                    when jsonb_typeof(f.value -> 'records') = 'array' then f.value -> 'records'
                    else '[]'::jsonb
                  end
                ) with ordinality as r
              ),
              '[]'::jsonb
            )
          )
          order by f.ordinality
        )
        from jsonb_array_elements(
          case
            when jsonb_typeof(s.result -> 'factor_results') = 'array' then s.result -> 'factor_results'
            else '[]'::jsonb
          end
        ) with ordinality as f
      ),
      '[]'::jsonb
    ),
    coalesce(
      (
        select jsonb_agg(
          jsonb_build_object(
            'practice_area_id', z.practice_area_id,
            'status', z.status,
            'shown_in_area_filter',
            case
              when s.listed
                and public.practice_area_membership_current(
                  s.attorney_id, s.jurisdiction_id, z.practice_area_id, clock_timestamp()
                )
              then (
                public.eligibility_assessment(
                  s.attorney_id, s.jurisdiction_id, z.practice_area_id, clock_timestamp()
                ) ->> 'result'
              ) = 'eligible'
              else false
            end
          )
          order by z.practice_area_id
        )
        from (
          select a.practice_area_id, a.status
          from public.practice_area_authorisations as a
          where a.attorney_id = s.attorney_id
            and a.jurisdiction_id = s.jurisdiction_id
          order by a.practice_area_id
          limit 50
        ) as z
      ),
      '[]'::jsonb
    ),
    (
      select count(*)::integer
      from (
        select 1
        from public.pricing_platform_policy(clock_timestamp()) as pp
        cross join public.pricing_fee_policy(s.jurisdiction_id, clock_timestamp()) as fp
        cross join public.pricing_attorney_offers(s.attorney_id) as o
        cross join lateral public.pricing_quote(
          s.attorney_id, s.jurisdiction_id, o.modality, o.duration_minutes, clock_timestamp()
        ) as q
        where pp.outcome = 'selected'
          and fp.outcome = 'selected'
          and o.currency_code = (fp.parameters ->> 'currency_code')
          and (pp.parameters -> 'permitted_modalities') ? o.modality
          and (pp.parameters -> 'permitted_durations_minutes') @> to_jsonb(o.duration_minutes)
          and q.outcome = 'priced'
          and q.currency_code = o.currency_code
          and q.attorney_listed_price_minor = o.listed_price_minor
        limit 100
      ) as c
    ),
    exists (
      select 1 from public.scheduling_offered_windows(s.attorney_id, s.jurisdiction_id, 1)
    )
  from assessed as s
  order by s.jurisdiction_name collate "C", s.jurisdiction_id;
$function$;

revoke all on function public.attorney_listing_readiness() from public, anon, authenticated, service_role;
grant execute on function public.attorney_listing_readiness() to authenticated;

comment on function public.attorney_listing_readiness() is
  'DEV-001 attorney listing readiness (release 4): for the caller''s own Attorney Profile, per licensed jurisdiction (at most 20), whether it is listed now (discovery_attorney_listed), the waitlist state, whether the display name is presentable, the live eligibility result with each factor''s and record''s outcome and reason code (never a policy value, version or evidence id), each membership''s status and whether the practice-area filter shows it, the number of visible current offers and whether a window is offered; an active User''s own applicant, under_review or approved Attorney Profile at aal2; authenticated only.';
