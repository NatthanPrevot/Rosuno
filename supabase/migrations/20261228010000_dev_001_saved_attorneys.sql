-- DEV-001: Saved attorneys (the design's client "Saved attorneys" page and the bookmark on an attorney's card and
-- profile; the owner removed the feature's deferred designation).
--
-- A client keeps up to 50 attorneys to compare, each in the jurisdiction the client saw the attorney in (the card and
-- the profile are jurisdiction-scoped). The record is the client's own and is private to them: no attorney, staff
-- member or other client reads it, and no read exposes who saved whom.
--
-- 1. public.client_saved_attorneys: one row per (client, attorney, jurisdiction); row level security on, every API
--    role stripped of table privileges, so it is read and written only by the three functions below.
-- 2. public.client_set_saved_attorney(attorney, jurisdiction, saved) returns text: the caller's own client profile
--    saves or removes an attorney. Saving requires the attorney to be listable in the jurisdiction now (the same rule
--    the directory applies) and the client to hold fewer than 50; removing is always allowed. Outcomes: saved,
--    removed, unchanged, unavailable, limit, invalid, denied. Every change is audited like the client's other
--    preferences.
-- 3. public.client_saved_attorneys() returns the caller's saved attorneys that are still listed, in the directory's
--    card shape with the jurisdiction (id and name) and when each was saved, newest first. An attorney no longer listed
--    is not drawn and not counted, but the record is kept: they reappear if the listing returns.
-- 4. public.client_saved_attorney_keys() returns the caller's saved (attorney, jurisdiction) pairs, so a directory or
--    profile page can draw the bookmark pressed.
--
-- Nothing here changes an existing function, table or policy.

create table public.client_saved_attorneys (
  client_id uuid not null references public.client_profiles (id) on delete cascade,
  attorney_id uuid not null references public.attorney_profiles (id) on delete cascade,
  jurisdiction_id uuid not null references public.jurisdictions (id) on delete cascade,
  saved_at timestamptz not null default clock_timestamp(),
  primary key (client_id, attorney_id, jurisdiction_id)
);

create index client_saved_attorneys_attorney_idx on public.client_saved_attorneys (attorney_id);
create index client_saved_attorneys_jurisdiction_idx on public.client_saved_attorneys (jurisdiction_id);

alter table public.client_saved_attorneys enable row level security;
revoke all on table public.client_saved_attorneys from public, anon, authenticated, service_role;

create function public.client_set_saved_attorney(p_attorney_id uuid, p_jurisdiction_id uuid, p_saved boolean)
returns text
language plpgsql
volatile
security definer
set search_path = pg_catalog, pg_temp
set lock_timeout = '3s'
as $function$
declare
  v_user uuid;
  v_client uuid;
  v_held integer;
begin
  if p_attorney_id is null or p_jurisdiction_id is null or p_saved is null then
    return 'invalid';
  end if;
  select c.user_id, c.client_id into v_user, v_client from public.lock_current_client() as c;
  if v_client is null then
    return 'denied';
  end if;
  if p_saved then
    if exists (
      select 1 from public.client_saved_attorneys as s
      where s.client_id = v_client and s.attorney_id = p_attorney_id and s.jurisdiction_id = p_jurisdiction_id
    ) then
      return 'unchanged';
    end if;
    if not public.discovery_attorney_listable(p_attorney_id, p_jurisdiction_id) then
      return 'unavailable';
    end if;
    select count(*) into v_held from public.client_saved_attorneys as s where s.client_id = v_client;
    if v_held >= 50 then
      return 'limit';
    end if;
    insert into public.client_saved_attorneys (client_id, attorney_id, jurisdiction_id, saved_at)
    values (v_client, p_attorney_id, p_jurisdiction_id, clock_timestamp());
    perform public.scheduling_audit(
      v_user, 'client', 'client_saved_attorney.save', 'client_profile', v_client,
      null,
      jsonb_build_object('attorney_id', p_attorney_id, 'jurisdiction_id', p_jurisdiction_id),
      null
    );
    return 'saved';
  end if;
  delete from public.client_saved_attorneys as s
  where s.client_id = v_client and s.attorney_id = p_attorney_id and s.jurisdiction_id = p_jurisdiction_id;
  if not found then
    return 'unchanged';
  end if;
  perform public.scheduling_audit(
    v_user, 'client', 'client_saved_attorney.remove', 'client_profile', v_client,
    jsonb_build_object('attorney_id', p_attorney_id, 'jurisdiction_id', p_jurisdiction_id),
    null,
    null
  );
  return 'removed';
end;
$function$;

create function public.client_saved_attorneys()
returns table (
  display_position integer,
  attorney_id uuid,
  display_name text,
  headline text,
  years_experience smallint,
  practice_areas text[],
  available_now boolean,
  has_scheduled_availability boolean,
  more_after boolean,
  jurisdiction_id uuid,
  jurisdiction_name text,
  saved_at timestamptz
)
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $function$
  with me as (
    select c.id as client_id
    from public.users as u
    join public.client_profiles as c on c.user_id = u.id
    where u.auth_user_id = auth.uid()
      and u.account_state = 'active'
    limit 1
  ),
  mine as (
    select s.attorney_id, s.jurisdiction_id, s.saved_at
    from public.client_saved_attorneys as s
    join me on me.client_id = s.client_id
    order by s.saved_at desc, s.attorney_id
    limit 50
  ),
  zones as (
    select distinct m.jurisdiction_id from mine as m
  ),
  sets as (
    select z.jurisdiction_id, p.attorney_id, p.display_name, p.headline, p.years_experience,
           p.available_now, p.has_scheduled_availability
    from zones as z
    cross join lateral public.discovery_presented_set_filtered(
      z.jurisdiction_id, null, 'any', null, null, null, null
    ) as p
    where p.display_position is not null
  )
  select
    (row_number() over (order by m.saved_at desc, m.attorney_id))::integer,
    m.attorney_id,
    t.display_name,
    public.discovery_presentable_text(t.headline),
    t.years_experience,
    public.discovery_practice_area_names(m.attorney_id, m.jurisdiction_id),
    t.available_now,
    t.has_scheduled_availability,
    false,
    m.jurisdiction_id,
    j.name,
    m.saved_at
  from mine as m
  join sets as t on t.attorney_id = m.attorney_id and t.jurisdiction_id = m.jurisdiction_id
  join public.jurisdictions as j on j.id = m.jurisdiction_id
  order by m.saved_at desc, m.attorney_id;
$function$;

create function public.client_saved_attorney_keys()
returns table (attorney_id uuid, jurisdiction_id uuid)
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $function$
  select s.attorney_id, s.jurisdiction_id
  from public.users as u
  join public.client_profiles as c on c.user_id = u.id
  join public.client_saved_attorneys as s on s.client_id = c.id
  where u.auth_user_id = auth.uid()
    and u.account_state = 'active'
  order by s.saved_at desc, s.attorney_id
  limit 50;
$function$;

revoke all on function public.client_set_saved_attorney(uuid, uuid, boolean)
  from public, anon, authenticated, service_role;
grant execute on function public.client_set_saved_attorney(uuid, uuid, boolean) to authenticated;
revoke all on function public.client_saved_attorneys() from public, anon, authenticated, service_role;
grant execute on function public.client_saved_attorneys() to authenticated;
revoke all on function public.client_saved_attorney_keys() from public, anon, authenticated, service_role;
grant execute on function public.client_saved_attorney_keys() to authenticated;

comment on table public.client_saved_attorneys is
  'DEV-001: a client''s saved attorneys (at most 50, each in the jurisdiction the client saw the attorney in); private to the client. Written only by client_set_saved_attorney and read only by client_saved_attorneys and client_saved_attorney_keys; no API role holds a privilege.';
comment on function public.client_set_saved_attorney(uuid, uuid, boolean) is
  'DEV-001: the caller''s own client profile saves (only a listable attorney, at most 50) or removes an attorney; returns saved, removed, unchanged, unavailable, limit, invalid or denied; audited.';
comment on function public.client_saved_attorneys() is
  'DEV-001: the caller''s own saved attorneys that are still listed, in the directory card shape with the jurisdiction and when saved, newest first; others are kept but not returned.';
comment on function public.client_saved_attorney_keys() is
  'DEV-001: the caller''s own saved (attorney, jurisdiction) pairs, newest first (at most 50).';
