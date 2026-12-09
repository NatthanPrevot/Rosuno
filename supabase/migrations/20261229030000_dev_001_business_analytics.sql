-- DEV-001: business analytics for staff (financial performance, conversion, retention, marketplace activity, daily
-- trends and a comparison with the previous period). Aggregates only: no name, message, review text, provider
-- reference or identifier of a person is ever returned.
--
-- staff_business_analytics(p_days, p_jurisdiction_id, p_path): EXECUTE for authenticated only (volatile security
-- definer, working tables of the call alone, dropped at its end, search_path pinned). Needs the global view_operations grant at aal2 (has_staff_capability; a scoped grant
-- reads nothing). The financial sections (finance_*) are returned only to a caller who also holds the global
-- manage_financial_operations grant. p_days is 7, 30 or 90 (anything else: no row). p_jurisdiction_id (null: all) and
-- p_path (null, 'instant' or 'scheduled') filter every section that can be filtered; an unknown value answers no row.
-- Rows are (section, period, dimension, detail, value bigint):
--   period 'current' is the last p_days days; 'previous' the p_days days before them; 'trend' a day of the current
--   window (dimension = the UTC date, zero included); 'now' a current, unwindowed fact.
--   requests     total, accepted, declined, expired, cancelled          (requests created in the period)
--   funnel       requested, authorized, accepted, completed             (the same requests, how far they went)
--   retention    clients, returning                                     (distinct clients who requested in the period;
--                                                                         returning: also requested before it began)
--   attorneys    accepting                                              (distinct attorneys with a request accepted
--                                                                         in the period)
--   finance_*    per currency (dimension): captured, platform_fee (platform fee of the captured payments), refunded,
--                payments (captured payments), over payments captured in the period
--   trend_requests, trend_completed (consultations that ended completed, by the day they were created),
--   trend_captured (dimension = currency, detail = date)
--   by_jurisdiction  top eight jurisdictions by requests in the current period (dimension = id, detail = name)
--   jurisdiction_option  the jurisdictions to filter by (dimension = id, detail = name)
-- Table-level ACLs and RLS are unchanged; no relation is added.

create function public.staff_business_analytics(p_days integer, p_jurisdiction_id uuid, p_path text)
returns table (section text, period text, dimension text, detail text, value bigint)
language plpgsql
volatile
security definer
set search_path = pg_catalog, pg_temp
as $function$
#variable_conflict use_column
declare
  v_now timestamptz := clock_timestamp();
  v_start timestamptz;
  v_prev timestamptz;
  v_finance boolean;
begin
  if p_days is null or p_days not in (7, 30, 90)
     or (p_path is not null and p_path not in ('instant', 'scheduled')) then
    return;
  end if;
  if public.has_staff_capability('view_operations', null, false) is not true then
    return;
  end if;
  if p_jurisdiction_id is not null and not exists (select 1 from public.jurisdictions as j where j.id = p_jurisdiction_id) then
    return;
  end if;
  v_finance := public.has_staff_capability('manage_financial_operations', null, false) is true;
  v_start := v_now - make_interval(days => p_days);
  v_prev := v_start - make_interval(days => p_days);

  -- The requests the filters keep, with how far each went (a working table of this call alone).
  drop table if exists pg_temp.analytics_requests;
  drop table if exists pg_temp.analytics_captures;
  create temporary table analytics_requests on commit drop as
    select r.id, r.client_id, r.state, r.created_at, r.accepted_at, r.request_path,
      (select count(*) from public.payment_transactions as pt
        where pt.consultation_request_id = r.id and pt.authorized_at is not null) > 0 as authorized,
      exists (select 1 from public.consultations as c where c.consultation_request_id = r.id and c.state = 'completed') as completed,
      (select c.attorney_id from public.consultations as c where c.consultation_request_id = r.id limit 1) as attorney_id,
      rf.jurisdiction_id
    from public.consultation_requests as r
    join public.referrals as rf on rf.id = r.referral_id
    where r.created_at >= v_prev
      and (p_path is null or r.request_path = p_path)
      and (p_jurisdiction_id is null or rf.jurisdiction_id = p_jurisdiction_id);

  return query
    select 'requests'::text, s.period, s.k, null::text,
      count(a.id) filter (where
        case s.k when 'total' then true when 'accepted' then a.accepted_at is not null
          else a.state = s.k end)::bigint
    from (values ('current'), ('previous')) as p(period)
    cross join unnest(array['total', 'accepted', 'declined', 'expired', 'cancelled']) as k(k)
    cross join lateral (select p.period, k.k) as s(period, k)
    left join analytics_requests as a on
      case s.period when 'current' then a.created_at >= v_start else a.created_at < v_start end
    group by s.period, s.k;
  return query
    select 'funnel'::text, s.period, s.k, null::text,
      count(a.id) filter (where
        case s.k when 'requested' then true when 'authorized' then a.authorized
          when 'accepted' then a.accepted_at is not null else a.completed end)::bigint
    from (values ('current'), ('previous')) as p(period)
    cross join unnest(array['requested', 'authorized', 'accepted', 'completed']) as k(k)
    cross join lateral (select p.period, k.k) as s(period, k)
    left join analytics_requests as a on
      case s.period when 'current' then a.created_at >= v_start else a.created_at < v_start end
    group by s.period, s.k;
  return query
    select 'retention'::text, p.period, 'clients'::text, null::text,
      (select count(distinct a.client_id) from analytics_requests as a
        where case p.period when 'current' then a.created_at >= v_start else a.created_at < v_start end)::bigint
    from (values ('current'), ('previous')) as p(period);
  return query
    select 'retention'::text, p.period, 'returning'::text, null::text,
      (select count(distinct a.client_id) from analytics_requests as a
        where case p.period when 'current' then a.created_at >= v_start else a.created_at < v_start end
          and exists (
            select 1 from public.consultation_requests as o
            where o.client_id = a.client_id
              and o.created_at < case p.period when 'current' then v_start else v_prev end))::bigint
    from (values ('current'), ('previous')) as p(period);
  return query
    select 'attorneys'::text, p.period, 'accepting'::text, null::text,
      (select count(distinct a.attorney_id) from analytics_requests as a
        where a.accepted_at is not null
          and case p.period when 'current' then a.accepted_at >= v_start else a.accepted_at >= v_prev and a.accepted_at < v_start end)::bigint
    from (values ('current'), ('previous')) as p(period);
  return query
    select 'trend_requests'::text, 'trend'::text, to_char(d.day, 'YYYY-MM-DD'), null::text,
      count(a.id)::bigint
    from generate_series((v_start at time zone 'UTC')::date, (v_now at time zone 'UTC')::date, interval '1 day') as d(day)
    left join analytics_requests as a on (a.created_at at time zone 'UTC')::date = d.day::date and a.created_at >= v_start
    group by d.day order by d.day;
  return query
    select 'trend_completed'::text, 'trend'::text, to_char(d.day, 'YYYY-MM-DD'), null::text,
      count(a.id)::bigint
    from generate_series((v_start at time zone 'UTC')::date, (v_now at time zone 'UTC')::date, interval '1 day') as d(day)
    left join analytics_requests as a on (a.created_at at time zone 'UTC')::date = d.day::date and a.created_at >= v_start and a.completed
    group by d.day order by d.day;
  if p_jurisdiction_id is null then
    return query
      select 'by_jurisdiction'::text, 'current'::text, j.id::text, j.name, count(a.id)::bigint
      from analytics_requests as a
      join public.jurisdictions as j on j.id = a.jurisdiction_id
      where a.created_at >= v_start
      group by j.id, j.name order by count(a.id) desc, j.name limit 8;
  end if;
  return query
    select 'jurisdiction_option'::text, 'now'::text, j.id::text, j.name, 0::bigint
    from public.jurisdictions as j order by j.name limit 100;

  if v_finance then
    -- Captured payments (their request kept by the filters), by currency.
    create temporary table analytics_captures on commit drop as
      select pt.currency_code::text as currency, pt.amount_captured_minor, pt.amount_refunded_minor, pt.captured_at,
        fc.platform_fee_minor
      from public.payment_transactions as pt
      join public.fee_calculations as fc on fc.id = pt.fee_calculation_id
      join public.consultation_requests as r on r.id = pt.consultation_request_id
      join public.referrals as rf on rf.id = r.referral_id
      where pt.captured_at >= v_prev
        and (p_path is null or r.request_path = p_path)
        and (p_jurisdiction_id is null or rf.jurisdiction_id = p_jurisdiction_id);
    return query
      select ('finance_' || s.k)::text, p.period, c.currency, null::text,
        coalesce(sum(case s.k when 'captured' then x.amount_captured_minor when 'platform_fee' then x.platform_fee_minor
          when 'refunded' then x.amount_refunded_minor else 1 end), 0)::bigint
      from (values ('current'), ('previous')) as p(period)
      cross join unnest(array['captured', 'platform_fee', 'refunded', 'payments']) as s(k)
      cross join (select distinct currency from analytics_captures) as c
      left join analytics_captures as x on x.currency = c.currency
        and case p.period when 'current' then x.captured_at >= v_start else x.captured_at < v_start end
      group by s.k, p.period, c.currency;
    return query
      select 'trend_captured'::text, 'trend'::text, c.currency, to_char(d.day, 'YYYY-MM-DD'),
        coalesce(sum(x.amount_captured_minor), 0)::bigint
      from generate_series((v_start at time zone 'UTC')::date, (v_now at time zone 'UTC')::date, interval '1 day') as d(day)
      cross join (select distinct currency from analytics_captures) as c
      left join analytics_captures as x on x.currency = c.currency and (x.captured_at at time zone 'UTC')::date = d.day::date
        and x.captured_at >= v_start
      group by c.currency, d.day order by c.currency, d.day;
  end if;
end;
$function$;

revoke all on function public.staff_business_analytics(integer, uuid, text) from public, anon, authenticated, service_role;
grant execute on function public.staff_business_analytics(integer, uuid, text) to authenticated;
