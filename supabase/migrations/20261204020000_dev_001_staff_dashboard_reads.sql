-- DEV-001 engineering program (WI-P2-DEV-001-ENGINEERING-PROGRAM, DEC-20261125-DEV-001-ENGINEERING-PROGRAM): the staff
-- dashboard reads (pass 6, PASS6-SPEC §3.3).
--
-- Three read-only functions for the administrative dashboard (/staff), each stable, security definer with a pinned
-- search_path, executable by authenticated only, answering nothing without an aal2 session. None writes, takes an
-- identity argument, or answers a person's name, email, User id, Intake, message or document content (the S11
-- minimum-necessary rule of staff_consultation; owner decision D5 keeps participant names off the dashboard).
--
-- - staff_queue_counts: exact counts of the staff queues, one section per capability. A section is answered only
--   when the caller holds that section's capability in some scope, and then every row of it is present (zeros
--   included), so a missing section means no capability. Each row counts exactly what the cited queue read lists for
--   the same caller, with the queue's own scope predicate:
--     requests.awaiting_attorney            staff_referrals (view_referral_operations per referral jurisdiction);
--                                           marker: the next response deadline still ahead
--     consultations.live, .outcome_due      staff_stale_consultations (manage_consultation_operations per referral
--                                           jurisdiction; outcome_due is its full predicate); marker: the earliest
--                                           start, the earliest window close
--     verification.under_review             staff_compliance_summary (compliance_profile_visible); marker: the
--                                           earliest profile change
--     practice_areas.waiting, .information_requested
--                                           staff_practice_area_queue's waiting and information_requested tabs (the
--                                           verification scope per membership, never the caller's own profile);
--                                           marker: the earliest submission
--     complaints.opened, .in_review, .escalated
--                                           staff_complaint_queue (manage_complaints per case jurisdiction); marker:
--                                           the earliest opening
--     reviews.submitted                     staff_review_queue (moderate_reviews per referral jurisdiction); marker:
--                                           the earliest submission
--     data_requests.submitted, .in_review   staff_data_request_queue (global manage_data_requests); marker: the
--                                           earliest submission
--     finance.exceptions_open, .disputes_open
--                                           staff_finance_exceptions open (global manage_financial_operations; the
--                                           financial family; disputes are dispute_opened); marker: the earliest
--                                           detection
--     review_exceptions.compliance, .operations
--                                           staff_review_exceptions open, each family on its own global capability;
--                                           marker: the earliest detection
--     break_glass.requested                 staff_break_glass_queue requested (approve_break_glass per resource
--                                           jurisdiction); marker: the earliest request
--     operations.jobs_escalated, .notifications_failed
--                                           staff_operations_summary (global view_operations): escalated jobs and
--                                           permanently failed email notifications; marker: the earliest
--   A change to any of these queues' predicates must be made here too (the dashboard proof's parity checks catch
--   drift).
-- - staff_dashboard_schedule(p_days 1..14): the time-ordered rows of the next p_days days, at most 200, by start (or
--   respond-by) time: consultations (manage_consultation_operations per referral jurisdiction) that are live, or
--   created, scheduled or ready with a confirmed booking ending after now and starting in the window, or instant and
--   created or ready without one; and requests awaiting the attorney (view_referral_operations per referral
--   jurisdiction) with their active held slot (included without a hold, or with one starting in the window) and
--   their response deadline. Identifiers, states, the request path, the requested modality and duration, and times
--   only.
-- - staff_marketplace_counts: for global view_operations only, per listed jurisdiction (as public_discovery_filters
--   derives them; the waitlist excluded; at most 100) the number of listed attorneys, of those available now and of
--   those with scheduled availability (discovery_presented_set, the directory's own public facts), then one total
--   row (a null jurisdiction) counting distinct attorneys.
--
-- No relation, column, policy, trigger, capability or seed is added. Rollback: forward-only; a separately authorized
-- corrective migration may drop the three functions; this migration, every earlier migration and the migration
-- history stay byte-identical.

-- ---------------------------------------------------------------------------
-- Queue counts.
-- ---------------------------------------------------------------------------

create function public.staff_queue_counts()
returns table (queue text, value bigint, marker_at timestamptz)
language plpgsql
stable
security definer
set search_path = pg_catalog, pg_temp
as $function$
#variable_conflict use_column
declare
  v_now timestamptz := clock_timestamp();
  v_caller uuid;
  v_family text;
begin
  if public.current_session_aal2() is not true then
    return;
  end if;
  if public.has_staff_capability('view_referral_operations', null, true) is true then
    return query
      select 'requests.awaiting_attorney'::text, count(*)::bigint,
        min(r.response_deadline_at) filter (where r.response_deadline_at > v_now)
      from public.consultation_requests as r
      join public.referrals as f on f.id = r.referral_id
      where r.state = 'awaiting_attorney'
        and public.has_staff_capability('view_referral_operations', f.jurisdiction_id, false);
  end if;
  if public.has_staff_capability('manage_consultation_operations', null, true) is true then
    return query
      select 'consultations.live'::text, count(*)::bigint, min(c.started_at)
      from public.consultations as c
      join public.consultation_requests as r on r.id = c.consultation_request_id
      join public.referrals as f on f.id = r.referral_id
      where c.state = 'live'
        and public.has_staff_capability('manage_consultation_operations', f.jurisdiction_id, false);
    return query
      select 'consultations.outcome_due'::text, count(*)::bigint, min(w.closes_at)
      from public.consultations as c
      join public.consultation_requests as r on r.id = c.consultation_request_id
      join public.referrals as f on f.id = r.referral_id
      left join public.bookings as k on k.consultation_id = c.id and k.status = 'confirmed'
      cross join lateral public.consultation_outcome_window(c.id, clock_timestamp()) as w
      where c.state in ('created', 'scheduled', 'ready', 'live')
        and case c.request_path
          when 'scheduled' then k.ends_at
          else coalesce(c.started_at, c.created_at) + make_interval(mins => r.requested_duration_minutes)
        end <= clock_timestamp()
        and public.has_staff_capability('manage_consultation_operations', f.jurisdiction_id, false)
        and w.closes_at is not null
        and w.closes_at <= clock_timestamp();
  end if;
  if public.has_manage_attorney_verification_scope(null, true) is true then
    return query
      select 'verification.under_review'::text, count(*)::bigint, min(a.updated_at)
      from public.attorney_profiles as a
      where a.profile_state = 'under_review'
        and public.compliance_profile_visible(a.id);
    select u.id into v_caller from public.users as u where u.auth_user_id = auth.uid();
    return query
      with tabs as (
        select t.tab, t.n
        from unnest(array['waiting', 'information_requested']) with ordinality as t(tab, n)
      ),
      rows as (
        select t.tab, coalesce(r.submitted_at, z.requested_at) as submitted_at
        from tabs as t
        cross join public.practice_area_authorisations as z
        join public.attorney_profiles as p on p.id = z.attorney_id
        join public.jurisdictions as j on j.id = z.jurisdiction_id
        join public.practice_areas as a on a.id = z.practice_area_id
        left join public.practice_area_requests as r
          on r.authorisation_id = z.id
         and r.state in (
           case t.tab when 'waiting' then 'submitted' else 'information_requested' end,
           case t.tab when 'waiting' then 'under_review' else 'information_requested' end
         )
        where public.has_manage_attorney_verification_scope(z.jurisdiction_id, false)
          and p.user_id is distinct from v_caller
          and case t.tab
            when 'waiting' then
              r.id is not null
              or (
                z.status = 'requested'
                and z.decided_at is null
                and not exists (
                  select 1 from public.practice_area_requests as x
                  where x.authorisation_id = z.id
                    and x.request_kind = 'area'
                    and x.state in ('submitted', 'under_review', 'information_requested')
                )
              )
            else r.id is not null
          end
      )
      select 'practice_areas.' || t.tab, count(w.tab)::bigint, min(w.submitted_at)
      from tabs as t
      left join rows as w on w.tab = t.tab
      group by t.tab, t.n
      order by t.n;
  end if;
  if public.has_staff_capability('manage_complaints', null, true) is true then
    return query
      select 'complaints.' || s.state, count(k.id)::bigint, min(k.opened_at)
      from unnest(array['opened', 'in_review', 'escalated']) with ordinality as s(state, n)
      left join public.complaint_cases as k
        on k.state = s.state
       and public.has_staff_capability('manage_complaints', k.jurisdiction_id, false)
      group by s.state, s.n
      order by s.n;
  end if;
  if public.has_staff_capability('moderate_reviews', null, true) is true then
    return query
      select 'reviews.submitted'::text, count(*)::bigint, min(v.submitted_at)
      from public.reviews as v
      join public.consultations as c on c.id = v.consultation_id
      join public.consultation_requests as q on q.id = c.consultation_request_id
      join public.referrals as f on f.id = q.referral_id
      where v.state = 'submitted'
        and public.has_staff_capability('moderate_reviews', f.jurisdiction_id, false);
  end if;
  if public.has_staff_capability('manage_data_requests', null, false) is true then
    return query
      select 'data_requests.' || s.state, count(d.id)::bigint, min(d.submitted_at)
      from unnest(array['submitted', 'in_review']) with ordinality as s(state, n)
      left join public.data_requests as d on d.state = s.state
      group by s.state, s.n
      order by s.n;
  end if;
  if public.has_staff_capability('manage_financial_operations', null, false) is true then
    return query
      select 'finance.exceptions_open'::text, count(*)::bigint, min(e.detected_at)
      from public.reconciliation_exceptions as e
      where public.exception_family(e.exception_type) = 'financial'
        and e.status = 'open';
    return query
      select 'finance.disputes_open'::text, count(*)::bigint, min(e.detected_at)
      from public.reconciliation_exceptions as e
      where public.exception_family(e.exception_type) = 'financial'
        and e.exception_type = 'dispute_opened'
        and e.status = 'open';
  end if;
  foreach v_family in array array['compliance', 'operations']
  loop
    if public.has_staff_capability(public.exception_family_capability(v_family), null, false) is true then
      return query
        select 'review_exceptions.' || v_family, count(*)::bigint, min(e.detected_at)
        from public.reconciliation_exceptions as e
        where public.exception_family(e.exception_type) = v_family
          and e.status = 'open';
    end if;
  end loop;
  if public.has_staff_capability('approve_break_glass', null, true) is true then
    return query
      select 'break_glass.requested'::text, count(*)::bigint, min(g.requested_at)
      from public.break_glass_grants as g
      where public.break_glass_state(g.approved_at, g.expires_at, g.revoked_at, statement_timestamp()) = 'requested'
        and public.has_staff_capability(
          'approve_break_glass',
          public.break_glass_resource_jurisdiction(g.resource_type, g.resource_id),
          false
        );
  end if;
  if public.has_staff_capability('view_operations', null, false) is true then
    return query
      select 'operations.jobs_escalated'::text, count(*)::bigint, min(coalesce(j.failed_at, j.created_at))
      from public.operational_jobs as j
      where j.state = 'escalated';
    return query
      select 'operations.notifications_failed'::text, count(*)::bigint, min(coalesce(x.failed_at, x.created_at))
      from public.notifications as x
      where x.channel = 'email'
        and x.state = 'permanently_failed';
  end if;
end;
$function$;

-- ---------------------------------------------------------------------------
-- The schedule of the next days.
-- ---------------------------------------------------------------------------

create function public.staff_dashboard_schedule(p_days integer)
returns table (
  item_kind text,
  item_id uuid,
  jurisdiction_id uuid,
  state text,
  request_path text,
  modality text,
  duration_minutes integer,
  starts_at timestamptz,
  ends_at timestamptz,
  respond_by timestamptz
)
language plpgsql
stable
security definer
set search_path = pg_catalog, pg_temp
as $function$
#variable_conflict use_column
declare
  v_now timestamptz := clock_timestamp();
  v_end timestamptz;
  v_consultations boolean;
  v_requests boolean;
begin
  if public.current_session_aal2() is not true
     or p_days is null
     or p_days not between 1 and 14 then
    return;
  end if;
  v_end := v_now + make_interval(days => p_days);
  v_consultations := public.has_staff_capability('manage_consultation_operations', null, true) is true;
  v_requests := public.has_staff_capability('view_referral_operations', null, true) is true;
  if not v_consultations and not v_requests then
    return;
  end if;
  return query
  with consultation_rows as (
    select
      'consultation'::text as item_kind,
      c.id as item_id,
      f.jurisdiction_id,
      c.state,
      c.request_path,
      r.requested_modality as modality,
      r.requested_duration_minutes as duration_minutes,
      k.starts_at,
      k.ends_at,
      null::timestamptz as respond_by
    from public.consultations as c
    join public.consultation_requests as r on r.id = c.consultation_request_id
    join public.referrals as f on f.id = r.referral_id
    left join lateral (
      select b.starts_at, b.ends_at
      from public.bookings as b
      where b.consultation_id = c.id and b.status = 'confirmed'
      order by b.created_at desc, b.id desc
      limit 1
    ) as k on true
    where v_consultations
      and public.has_staff_capability('manage_consultation_operations', f.jurisdiction_id, false)
      and (
        c.state = 'live'
        or (c.state in ('created', 'scheduled', 'ready')
            and k.starts_at is not null
            and k.ends_at > v_now
            and k.starts_at < v_end)
        or (c.state in ('created', 'ready')
            and c.request_path = 'instant'
            and k.starts_at is null)
      )
  ),
  request_rows as (
    select
      'request'::text as item_kind,
      r.id as item_id,
      f.jurisdiction_id,
      r.state,
      r.request_path,
      r.requested_modality as modality,
      r.requested_duration_minutes as duration_minutes,
      h.slot_start_at as starts_at,
      h.slot_end_at as ends_at,
      r.response_deadline_at as respond_by
    from public.consultation_requests as r
    join public.referrals as f on f.id = r.referral_id
    left join public.slot_holds as h
      on h.consultation_request_id = r.id
     and h.released_at is null
     and h.expires_at > v_now
    where v_requests
      and r.state = 'awaiting_attorney'
      and public.has_staff_capability('view_referral_operations', f.jurisdiction_id, false)
      and (h.id is null or h.slot_start_at < v_end)
  )
  select x.item_kind, x.item_id, x.jurisdiction_id, x.state, x.request_path, x.modality, x.duration_minutes,
    x.starts_at, x.ends_at, x.respond_by
  from (
    select * from consultation_rows
    union all
    select * from request_rows
  ) as x
  order by coalesce(x.starts_at, x.respond_by) nulls last, x.item_kind, x.item_id
  limit 200;
end;
$function$;

-- ---------------------------------------------------------------------------
-- Marketplace counts.
-- ---------------------------------------------------------------------------

create function public.staff_marketplace_counts()
returns table (jurisdiction_id uuid, listed bigint, available_now bigint, scheduled bigint)
language plpgsql
stable
security definer
set search_path = pg_catalog, pg_temp
as $function$
#variable_conflict use_column
begin
  if public.current_session_aal2() is not true
     or public.has_staff_capability('view_operations', null, false) is not true then
    return;
  end if;
  return query
  with jurisdictions as (
    select j.id, j.name, j.code
    from (
      select x.id, x.code, x.name
      from public.jurisdictions as x
      where exists (
        select 1
        from public.licenses as l
        join public.attorney_profiles as p on p.id = l.attorney_id
        where l.jurisdiction_id = x.id
          and p.profile_state = 'approved'
      )
      order by x.name collate "C", x.code collate "C"
      limit 100
    ) as j
    where public.discovery_jurisdiction_listed(j.id)
  ),
  listed as (
    select j.id as jurisdiction_id, j.name, j.code, s.attorney_id, s.available_now, s.has_scheduled_availability
    from jurisdictions as j
    cross join lateral public.discovery_presented_set(j.id, null, 'any', null) as s
    where s.display_position is not null
  ),
  per_jurisdiction as (
    select j.id as jurisdiction_id, j.name, j.code,
      count(l.attorney_id)::bigint as listed,
      count(l.attorney_id) filter (where l.available_now)::bigint as available_now,
      count(l.attorney_id) filter (where l.has_scheduled_availability)::bigint as scheduled
    from jurisdictions as j
    left join listed as l on l.jurisdiction_id = j.id
    group by j.id, j.name, j.code
  )
  select x.jurisdiction_id, x.listed, x.available_now, x.scheduled
  from (
    select p.jurisdiction_id, p.listed, p.available_now, p.scheduled, 0 as n, p.name, p.code
    from per_jurisdiction as p
    union all
    select null::uuid,
      count(distinct l.attorney_id)::bigint,
      count(distinct l.attorney_id) filter (where l.available_now)::bigint,
      count(distinct l.attorney_id) filter (where l.has_scheduled_availability)::bigint,
      1, null::text, null::text
    from listed as l
  ) as x
  order by x.n, x.name collate "C", x.code collate "C";
end;
$function$;

-- ---------------------------------------------------------------------------
-- Function privileges.
-- ---------------------------------------------------------------------------

revoke all on function public.staff_queue_counts()
  from public, anon, authenticated, service_role;
grant execute on function public.staff_queue_counts() to authenticated;
revoke all on function public.staff_dashboard_schedule(integer)
  from public, anon, authenticated, service_role;
grant execute on function public.staff_dashboard_schedule(integer) to authenticated;
revoke all on function public.staff_marketplace_counts()
  from public, anon, authenticated, service_role;
grant execute on function public.staff_marketplace_counts() to authenticated;

-- ---------------------------------------------------------------------------
-- Comments.
-- ---------------------------------------------------------------------------

comment on function public.staff_queue_counts() is
  'DEV-001 (staff, aal2): exact counts of the staff queues, one section per capability held in some scope (every row of a held section, zeros included), each counting what its queue read lists for the caller, with a marker time. Identifiers and counts only; persists nothing.';
comment on function public.staff_dashboard_schedule(integer) is
  'DEV-001 (staff, aal2): the next 1 to 14 days of upcoming and live consultations (manage_consultation_operations per jurisdiction) and requests awaiting the attorney with their held slot and response deadline (view_referral_operations per jurisdiction); at most 200, by time. No participant identity; persists nothing.';
comment on function public.staff_marketplace_counts() is
  'DEV-001 (staff, aal2, global view_operations): per listed jurisdiction the listed attorneys, those available now and those with scheduled availability (the directory''s public facts), then a distinct total. Persists nothing.';
