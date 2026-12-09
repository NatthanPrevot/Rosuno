-- DEV-001: saved payment methods (the design's client "Payment methods" in Payments and Settings; the owner included
-- saved payment methods with secure provider-managed storage and explicit client consent).
--
-- Card data never reaches Rosuno. The client adds a card on the provider's hosted page (a setup-mode Checkout Session
-- on the provider customer Rosuno keeps for the client), and Rosuno records only provider references plus the display
-- facts the provider reports for a card (brand, last four digits, expiry month and year). Nothing here charges a saved
-- method: a saved method is stored for the client's convenience and is never used without a separate decision.
--
-- 1. public.client_payment_customers: the provider customer reference, one per client and provider.
-- 2. public.client_payment_method_setups: one row per hosted setup session, written only after the client's explicit
--    consent (the consent instant and the consent text's version code are recorded with it).
-- 3. public.client_saved_payment_methods: the recorded cards, at most five active per client; removal keeps the row
--    with removed_at so the consent history is kept, and the provider reference is detached first.
-- All three have row level security on and every API role stripped of table privileges; they are read and written only
-- by the seven functions below, each derived from the caller's session (lock_current_client), EXECUTE for
-- authenticated only, every change audited.

create table public.client_payment_customers (
  client_id uuid not null references public.client_profiles (id) on delete cascade,
  provider_code text not null check (provider_code ~ '^[a-z][a-z0-9_]{1,31}$'),
  customer_ref text not null check (customer_ref ~ '^[A-Za-z0-9_]{3,255}$'),
  created_at timestamptz not null default clock_timestamp(),
  primary key (client_id, provider_code),
  unique (provider_code, customer_ref)
);

create table public.client_payment_method_setups (
  id uuid primary key default gen_random_uuid(),
  client_id uuid not null references public.client_profiles (id) on delete cascade,
  provider_code text not null check (provider_code ~ '^[a-z][a-z0-9_]{1,31}$'),
  session_ref text not null check (session_ref ~ '^[A-Za-z0-9_]{3,255}$'),
  consent_version text not null check (consent_version ~ '^[a-z0-9][a-z0-9_.-]{0,31}$'),
  consent_at timestamptz not null default clock_timestamp(),
  state text not null default 'pending' check (state in ('pending', 'completed', 'closed')),
  created_at timestamptz not null default clock_timestamp(),
  completed_at timestamptz,
  check ((state = 'completed') = (completed_at is not null)),
  unique (provider_code, session_ref)
);

create index client_payment_method_setups_client_idx on public.client_payment_method_setups (client_id, created_at desc);

create table public.client_saved_payment_methods (
  id uuid primary key default gen_random_uuid(),
  client_id uuid not null references public.client_profiles (id) on delete cascade,
  provider_code text not null check (provider_code ~ '^[a-z][a-z0-9_]{1,31}$'),
  method_ref text not null check (method_ref ~ '^[A-Za-z0-9_]{3,255}$'),
  brand text not null check (brand ~ '^[a-z][a-z0-9_]{0,31}$'),
  last4 text not null check (last4 ~ '^[0-9]{4}$'),
  exp_month smallint not null check (exp_month between 1 and 12),
  exp_year smallint not null check (exp_year between 2000 and 2200),
  setup_id uuid not null references public.client_payment_method_setups (id),
  consent_at timestamptz not null,
  created_at timestamptz not null default clock_timestamp(),
  removed_at timestamptz,
  unique (provider_code, method_ref)
);

create index client_saved_payment_methods_client_idx
  on public.client_saved_payment_methods (client_id, created_at desc) where removed_at is null;

alter table public.client_payment_customers enable row level security;
alter table public.client_payment_method_setups enable row level security;
alter table public.client_saved_payment_methods enable row level security;
revoke all on table public.client_payment_customers from public, anon, authenticated, service_role;
revoke all on table public.client_payment_method_setups from public, anon, authenticated, service_role;
revoke all on table public.client_saved_payment_methods from public, anon, authenticated, service_role;

-- The caller's setup context: the provider customer reference (null before the first card), the open setup session
-- reference (null when none within the last day) and the number of active saved methods. Always one row for a client,
-- no row otherwise.
create function public.client_payment_method_context(p_provider text)
returns table (customer_ref text, pending_session_ref text, active_methods integer)
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $function$
  select
    (select c.customer_ref from public.client_payment_customers as c
      where c.client_id = me.client_id and c.provider_code = p_provider),
    (select s.session_ref from public.client_payment_method_setups as s
      where s.client_id = me.client_id and s.provider_code = p_provider and s.state = 'pending'
        and s.created_at > clock_timestamp() - interval '1 day'
      order by s.created_at desc limit 1),
    (select count(*)::integer from public.client_saved_payment_methods as m
      where m.client_id = me.client_id and m.removed_at is null)
  from (
    select c.id as client_id
    from public.users as u
    join public.client_profiles as c on c.user_id = u.id
    where u.auth_user_id = auth.uid()
      and u.account_state = 'active'
    limit 1
  ) as me
  where p_provider ~ '^[a-z][a-z0-9_]{1,31}$';
$function$;

-- The caller's active saved methods, newest first. Display facts only.
create function public.client_saved_payment_methods()
returns table (id uuid, brand text, last4 text, exp_month smallint, exp_year smallint, saved_at timestamptz)
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $function$
  select m.id, m.brand, m.last4, m.exp_month, m.exp_year, m.created_at
  from public.client_saved_payment_methods as m
  join public.client_profiles as c on c.id = m.client_id
  join public.users as u on u.id = c.user_id
  where u.auth_user_id = auth.uid()
    and u.account_state = 'active'
    and m.removed_at is null
  order by m.created_at desc, m.id
  limit 5;
$function$;

-- Records the provider customer reference for the caller (the first one wins; the answer is the reference now held).
create function public.client_record_payment_customer(p_provider text, p_customer_ref text)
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
  v_ref text;
begin
  if p_provider is null or p_provider !~ '^[a-z][a-z0-9_]{1,31}$'
    or p_customer_ref is null or p_customer_ref !~ '^[A-Za-z0-9_]{3,255}$' then
    return null;
  end if;
  select c.user_id, c.client_id into v_user, v_client from public.lock_current_client() as c;
  if v_client is null then
    return null;
  end if;
  insert into public.client_payment_customers (client_id, provider_code, customer_ref)
  values (v_client, p_provider, p_customer_ref)
  on conflict (client_id, provider_code) do nothing;
  select c.customer_ref into v_ref from public.client_payment_customers as c
  where c.client_id = v_client and c.provider_code = p_provider;
  if v_ref = p_customer_ref then
    perform public.scheduling_audit(
      v_user, 'client', 'client_payment_customer.record', 'client_profile', v_client, null,
      jsonb_build_object('provider', p_provider), null
    );
  end if;
  return v_ref;
end;
$function$;

-- Records the client's explicit consent and the hosted setup session it was given for. Outcomes: started, limit
-- (five active methods), invalid, denied.
create function public.client_begin_payment_method_setup(p_provider text, p_session_ref text, p_consent_version text)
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
begin
  if p_provider is null or p_provider !~ '^[a-z][a-z0-9_]{1,31}$'
    or p_session_ref is null or p_session_ref !~ '^[A-Za-z0-9_]{3,255}$'
    or p_consent_version is null or p_consent_version !~ '^[a-z0-9][a-z0-9_.-]{0,31}$' then
    return 'invalid';
  end if;
  select c.user_id, c.client_id into v_user, v_client from public.lock_current_client() as c;
  if v_client is null then
    return 'denied';
  end if;
  if (select count(*) from public.client_saved_payment_methods as m
      where m.client_id = v_client and m.removed_at is null) >= 5 then
    return 'limit';
  end if;
  update public.client_payment_method_setups as s set state = 'closed'
  where s.client_id = v_client and s.provider_code = p_provider and s.state = 'pending';
  insert into public.client_payment_method_setups (client_id, provider_code, session_ref, consent_version)
  values (v_client, p_provider, p_session_ref, p_consent_version);
  perform public.scheduling_audit(
    v_user, 'client', 'client_payment_method.consent', 'client_profile', v_client, null,
    jsonb_build_object('provider', p_provider, 'consent_version', p_consent_version), null
  );
  return 'started';
end;
$function$;

-- Records the card the provider reports for the caller's own setup session. Outcomes: added, unchanged (the same
-- method already recorded), limit, invalid, denied (no such pending setup of the caller's).
create function public.client_complete_payment_method_setup(
  p_provider text, p_session_ref text, p_method_ref text, p_brand text, p_last4 text,
  p_exp_month integer, p_exp_year integer
)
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
  v_setup public.client_payment_method_setups%rowtype;
  v_id uuid;
begin
  if p_provider is null or p_provider !~ '^[a-z][a-z0-9_]{1,31}$'
    or p_session_ref is null or p_session_ref !~ '^[A-Za-z0-9_]{3,255}$'
    or p_method_ref is null or p_method_ref !~ '^[A-Za-z0-9_]{3,255}$'
    or p_brand is null or p_brand !~ '^[a-z][a-z0-9_]{0,31}$'
    or p_last4 is null or p_last4 !~ '^[0-9]{4}$'
    or p_exp_month is null or p_exp_month not between 1 and 12
    or p_exp_year is null or p_exp_year not between 2000 and 2200 then
    return 'invalid';
  end if;
  select c.user_id, c.client_id into v_user, v_client from public.lock_current_client() as c;
  if v_client is null then
    return 'denied';
  end if;
  select * into v_setup from public.client_payment_method_setups as s
  where s.client_id = v_client and s.provider_code = p_provider and s.session_ref = p_session_ref
  for update;
  if not found then
    return 'denied';
  end if;
  if v_setup.state = 'completed' then
    return 'unchanged';
  end if;
  if v_setup.state <> 'pending' then
    return 'denied';
  end if;
  if exists (select 1 from public.client_saved_payment_methods as m
             where m.provider_code = p_provider and m.method_ref = p_method_ref) then
    update public.client_payment_method_setups set state = 'completed', completed_at = clock_timestamp()
    where id = v_setup.id;
    return 'unchanged';
  end if;
  if (select count(*) from public.client_saved_payment_methods as m
      where m.client_id = v_client and m.removed_at is null) >= 5 then
    return 'limit';
  end if;
  insert into public.client_saved_payment_methods
    (client_id, provider_code, method_ref, brand, last4, exp_month, exp_year, setup_id, consent_at)
  values
    (v_client, p_provider, p_method_ref, p_brand, p_last4, p_exp_month, p_exp_year, v_setup.id, v_setup.consent_at)
  returning id into v_id;
  update public.client_payment_method_setups set state = 'completed', completed_at = clock_timestamp()
  where id = v_setup.id;
  perform public.scheduling_audit(
    v_user, 'client', 'client_payment_method.add', 'client_profile', v_client, null,
    jsonb_build_object('method_id', v_id, 'provider', p_provider), null
  );
  return 'added';
end;
$function$;

-- Closes the caller's own pending setup (the hosted session ended without a card).
create function public.client_close_payment_method_setup(p_provider text, p_session_ref text)
returns text
language plpgsql
volatile
security definer
set search_path = pg_catalog, pg_temp
set lock_timeout = '3s'
as $function$
declare
  v_client uuid;
begin
  if p_provider is null or p_provider !~ '^[a-z][a-z0-9_]{1,31}$'
    or p_session_ref is null or p_session_ref !~ '^[A-Za-z0-9_]{3,255}$' then
    return 'invalid';
  end if;
  select c.client_id into v_client from public.lock_current_client() as c;
  if v_client is null then
    return 'denied';
  end if;
  update public.client_payment_method_setups as s set state = 'closed'
  where s.client_id = v_client and s.provider_code = p_provider and s.session_ref = p_session_ref
    and s.state = 'pending';
  return case when found then 'closed' else 'unchanged' end;
end;
$function$;

-- The provider reference of one of the caller's active saved methods, for detaching it at the provider (null when it is
-- not the caller's or is already removed).
create function public.client_payment_method_removal_ref(p_method_id uuid)
returns table (provider_code text, method_ref text)
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $function$
  select m.provider_code, m.method_ref
  from public.client_saved_payment_methods as m
  join public.client_profiles as c on c.id = m.client_id
  join public.users as u on u.id = c.user_id
  where m.id = p_method_id
    and u.auth_user_id = auth.uid()
    and u.account_state = 'active'
    and m.removed_at is null;
$function$;

-- Marks one of the caller's saved methods removed, after the provider detached it. Outcomes: removed, unchanged,
-- invalid, denied.
create function public.client_remove_saved_payment_method(p_method_id uuid)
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
begin
  if p_method_id is null then
    return 'invalid';
  end if;
  select c.user_id, c.client_id into v_user, v_client from public.lock_current_client() as c;
  if v_client is null then
    return 'denied';
  end if;
  update public.client_saved_payment_methods as m set removed_at = clock_timestamp()
  where m.id = p_method_id and m.client_id = v_client and m.removed_at is null;
  if not found then
    return 'unchanged';
  end if;
  perform public.scheduling_audit(
    v_user, 'client', 'client_payment_method.remove', 'client_profile', v_client,
    jsonb_build_object('method_id', p_method_id), null, null
  );
  return 'removed';
end;
$function$;

revoke all on function public.client_payment_method_context(text) from public, anon, authenticated, service_role;
revoke all on function public.client_saved_payment_methods() from public, anon, authenticated, service_role;
revoke all on function public.client_record_payment_customer(text, text) from public, anon, authenticated, service_role;
revoke all on function public.client_begin_payment_method_setup(text, text, text) from public, anon, authenticated, service_role;
revoke all on function public.client_complete_payment_method_setup(text, text, text, text, text, integer, integer) from public, anon, authenticated, service_role;
revoke all on function public.client_close_payment_method_setup(text, text) from public, anon, authenticated, service_role;
revoke all on function public.client_payment_method_removal_ref(uuid) from public, anon, authenticated, service_role;
revoke all on function public.client_remove_saved_payment_method(uuid) from public, anon, authenticated, service_role;
grant execute on function public.client_payment_method_context(text) to authenticated;
grant execute on function public.client_saved_payment_methods() to authenticated;
grant execute on function public.client_record_payment_customer(text, text) to authenticated;
grant execute on function public.client_begin_payment_method_setup(text, text, text) to authenticated;
grant execute on function public.client_complete_payment_method_setup(text, text, text, text, text, integer, integer) to authenticated;
grant execute on function public.client_close_payment_method_setup(text, text) to authenticated;
grant execute on function public.client_payment_method_removal_ref(uuid) to authenticated;
grant execute on function public.client_remove_saved_payment_method(uuid) to authenticated;
