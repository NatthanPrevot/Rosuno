-- DEV-001: marketplace analytics for staff (counts only, no personal data).
--
-- One read, staff_marketplace_analytics(p_days), EXECUTE for authenticated only (stable security definer, search_path
-- pinned), answering counts for staff holding the global view_operations grant at aal2 (has_staff_capability; a
-- jurisdiction-scoped grant reads nothing, because every count spans every jurisdiction). p_days is one of 7, 30 or
-- 90; any other value answers no row. Each row is (metric, dimension, value); every listed dimension is answered,
-- zero included, so a missing row is never mistaken for zero. No name, identifier of a person, message, review text
-- or provider reference is ever returned.
--   requests_by_path     instant | scheduled (requests created in the window);
--   requests_by_state    the eight request states (requests created in the window);
--   consultations        the eight consultation states (consultations created in the window);
--   payments             the thirteen payment states (payment transactions created in the window);
--   reviews              submitted | published | rejected (reviews submitted in the window), then rating_sum and
--                        rating_count over published reviews submitted in the window;
--   clients_new          client profiles created in the window;
--   attorneys            live | paused (marketplace listings, current, not windowed);
--   saved_attorneys      saves recorded in the window.
-- Table-level ACLs and RLS are unchanged; no relation is added.

create function public.staff_marketplace_analytics(p_days integer)
returns table (metric text, dimension text, value bigint)
language plpgsql
stable
security definer
set search_path = pg_catalog, pg_temp
as $function$
#variable_conflict use_column
declare
  v_since timestamptz;
begin
  if p_days is null or p_days not in (7, 30, 90) then
    return;
  end if;
  if public.has_staff_capability('view_operations', null, false) is not true then
    return;
  end if;
  v_since := clock_timestamp() - make_interval(days => p_days);
  return query
    select 'requests_by_path'::text, s.k, count(r.id)::bigint
    from unnest(array['instant', 'scheduled']) with ordinality as s(k, n)
    left join public.consultation_requests as r on r.request_path = s.k and r.created_at >= v_since
    group by s.k, s.n order by s.n;
  return query
    select 'requests_by_state'::text, s.k, count(r.id)::bigint
    from unnest(array['created', 'payment_authorized', 'slot_held', 'awaiting_attorney', 'accepted', 'declined',
      'expired', 'cancelled']) with ordinality as s(k, n)
    left join public.consultation_requests as r on r.state = s.k and r.created_at >= v_since
    group by s.k, s.n order by s.n;
  return query
    select 'consultations'::text, s.k, count(c.id)::bigint
    from unnest(array['created', 'scheduled', 'ready', 'live', 'completed', 'cancelled', 'no_show',
      'technical_failure']) with ordinality as s(k, n)
    left join public.consultations as c on c.state = s.k and c.created_at >= v_since
    group by s.k, s.n order by s.n;
  return query
    select 'payments'::text, s.k, count(p.id)::bigint
    from unnest(array['pending_authorization', 'authorized', 'failed', 'cancelled', 'release_pending',
      'authorization_released', 'capture_pending', 'captured', 'capture_failed', 'refund_pending',
      'partially_refunded', 'fully_refunded', 'charged_back']) with ordinality as s(k, n)
    left join public.payment_transactions as p on p.state = s.k and p.created_at >= v_since
    group by s.k, s.n order by s.n;
  return query
    select 'reviews'::text, s.k, count(v.id)::bigint
    from unnest(array['submitted', 'published', 'rejected']) with ordinality as s(k, n)
    left join public.reviews as v on v.state = s.k and v.submitted_at >= v_since
    group by s.k, s.n order by s.n;
  return query
    select 'reviews'::text, 'rating_sum'::text, coalesce(sum(v.rating), 0)::bigint
    from public.reviews as v where v.state = 'published' and v.submitted_at >= v_since;
  return query
    select 'reviews'::text, 'rating_count'::text, count(v.id)::bigint
    from public.reviews as v where v.state = 'published' and v.submitted_at >= v_since;
  return query
    select 'clients_new'::text, 'new'::text, count(c.id)::bigint
    from public.client_profiles as c where c.created_at >= v_since;
  return query
    select 'attorneys'::text, s.k, count(l.attorney_id)::bigint
    from unnest(array['live', 'paused']) with ordinality as s(k, n)
    left join public.attorney_marketplace_listings as l on l.listing_state = s.k
    group by s.k, s.n order by s.n;
  return query
    select 'saved_attorneys'::text, 'saved'::text, count(*)::bigint
    from public.client_saved_attorneys as a where a.saved_at >= v_since;
end;
$function$;

revoke all on function public.staff_marketplace_analytics(integer) from public, anon, authenticated, service_role;
grant execute on function public.staff_marketplace_analytics(integer) to authenticated;
