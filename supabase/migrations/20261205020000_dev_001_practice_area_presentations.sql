-- DEV-001 engineering program (WI-P2-DEV-001-ENGINEERING-PROGRAM, DEC-20261125-DEV-001-ENGINEERING-PROGRAM): the
-- practice-area presentations, the home page's area descriptions and example situations (pass 7; PASS6-SPEC §1.3 and
-- the integrator's decision J-5: audited direct edits by holders of the catalogue capability; nothing seeded).
--
-- The owner's UI/UX design (Home.dc.html, "Browse by legal issue") shows each practice area with a one-line summary
-- and up to four plain client phrasings ("situations people often start with"). The copy is the owner's launch
-- configuration, entered on the staff catalogue: it is not legal, regulatory or policy text, it classifies nothing,
-- and no row is written here (PUB-COPY covers the owner's approval of public copy before production). With no row an
-- area shows its name and links only. practice_areas is an M4 relation, so nothing is added to it: the copy lives in
-- its own relation, keyed by the area.
--
-- Added:
-- - public.practice_area_presentations: one row per practice area (practice_area_id, the primary key and a foreign key
--   restricting update and delete), summary (null, or 1 to 120 characters of professional text), examples (up to 4
--   distinct items of 3 to 120 characters of professional text, none null; empty by default), created_at and
--   updated_at. Guarded for every role: the area and the creation time never change and rows are never deleted or
--   truncated (clearing is a summary of null and no examples); updated_at is kept by set_updated_at. Row security on;
--   SELECT for authenticated only, and only to a holder of the global manage_jurisdiction_configuration grant (the
--   catalogue's own rule); no API role writes it directly.
-- - practice_area_examples_valid (internal, immutable, executable by no API role): the examples rule above.
-- - staff_set_practice_area_presentation (authenticated; volatile, security definer): sets one area's summary and
--   examples at the version the caller saw (null for the first save), under the global
--   manage_jurisdiction_configuration grant at aal2 (lock_current_capability_staff, as staff_create_practice_area);
--   the same values change nothing; every change writes one configuration audit event
--   (practice_area_presentation.changed, before and after holding the public copy only). Outcomes: created | applied |
--   unchanged | invalid | denied | not_found | conflict.
-- - public_practice_area_presentations (anon and authenticated; stable, security definer): the active areas' copy, at
--   most 200, by name ("C" collation, the catalogue's own order), each summary and example passed through
--   discovery_presentable_text (a banned claim is withheld: a withheld summary is null, a withheld example dropped); an
--   area left with neither is not answered.
-- No existing function, relation, column, policy, policy type or capability is changed; no trigger is added to an
-- existing relation.
--
-- Rollback is forward-only: a separately authorized corrective migration may drop the relation with its functions;
-- no existing row is changed by anything here.

-- ---------------------------------------------------------------------------
-- The examples rule (internal).
-- ---------------------------------------------------------------------------

create function public.practice_area_examples_valid(p_examples text[])
returns boolean
language sql
immutable
security invoker
set search_path = pg_catalog, pg_temp
as $function$
  select p_examples is not null
    and coalesce(array_ndims(p_examples), 1) = 1
    and cardinality(p_examples) <= 4
    and not exists (
      select 1
      from unnest(p_examples) as x
      where x is null
         or char_length(x) < 3
         or not public.professional_text_within(x, 120)
    )
    and cardinality(p_examples) = (select count(distinct x) from unnest(p_examples) as x);
$function$;

-- ---------------------------------------------------------------------------
-- The relation.
-- ---------------------------------------------------------------------------

create table public.practice_area_presentations (
  practice_area_id uuid primary key,
  summary text,
  examples text[] not null default '{}',
  created_at timestamptz not null default statement_timestamp(),
  updated_at timestamptz not null default statement_timestamp(),
  constraint practice_area_presentations_practice_area_id_fkey
    foreign key (practice_area_id)
    references public.practice_areas (id)
    on update restrict
    on delete restrict,
  constraint practice_area_presentations_summary_check
    check (summary is null or public.professional_text_within(summary, 120)),
  constraint practice_area_presentations_examples_check
    check (public.practice_area_examples_valid(examples))
);

alter table public.practice_area_presentations enable row level security;

create function public.practice_area_presentations_guard()
returns trigger
language plpgsql
security invoker
set search_path = pg_catalog, pg_temp
as $function$
begin
  if tg_op = 'TRUNCATE' or tg_op = 'DELETE' then
    raise exception 'public.practice_area_presentations rows are never deleted'
      using errcode = '55000';
  end if;
  if new.practice_area_id is distinct from old.practice_area_id
     or new.created_at is distinct from old.created_at then
    raise exception 'a practice-area presentation keeps its practice area and creation'
      using errcode = '55000';
  end if;
  return new;
end;
$function$;

create trigger practice_area_presentations_guard
before update or delete on public.practice_area_presentations
for each row
execute function public.practice_area_presentations_guard();

create trigger practice_area_presentations_no_truncate
before truncate on public.practice_area_presentations
for each statement
execute function public.practice_area_presentations_guard();

create trigger practice_area_presentations_set_updated_at
before update on public.practice_area_presentations
for each row
execute function public.set_updated_at();

create policy practice_area_presentations_select on public.practice_area_presentations
  for select to authenticated
  using (public.has_staff_capability('manage_jurisdiction_configuration', null, false));

revoke all on table public.practice_area_presentations from public, anon, authenticated, service_role;
grant select on table public.practice_area_presentations to authenticated;

-- ---------------------------------------------------------------------------
-- The staff change (the catalogue capability, aal2; authenticated only).
-- ---------------------------------------------------------------------------

create function public.staff_set_practice_area_presentation(
  p_practice_area_id uuid,
  p_expected_updated_at timestamptz,
  p_summary text,
  p_examples text[]
)
returns table (outcome text, updated_at timestamptz)
language plpgsql
volatile
security definer
set search_path = pg_catalog, pg_temp
set lock_timeout = '3s'
as $function$
#variable_conflict use_column
declare
  v_staff uuid;
  v_before public.practice_area_presentations;
  v_after public.practice_area_presentations;
begin
  if p_practice_area_id is null
     or not public.professional_text_within(p_summary, 120)
     or not public.practice_area_examples_valid(p_examples) then
    return query select 'invalid'::text, null::timestamptz;
    return;
  end if;
  v_staff := public.lock_current_capability_staff('manage_jurisdiction_configuration', null);
  if v_staff is null then
    return query select 'denied'::text, null::timestamptz;
    return;
  end if;
  perform 1 from public.practice_areas as a where a.id = p_practice_area_id for key share;
  if not found then
    return query select 'not_found'::text, null::timestamptz;
    return;
  end if;
  select p.* into v_before
  from public.practice_area_presentations as p
  where p.practice_area_id = p_practice_area_id
  for no key update;
  if v_before.practice_area_id is null then
    if p_expected_updated_at is not null then
      return query select 'conflict'::text, null::timestamptz;
      return;
    end if;
    if p_summary is null and cardinality(p_examples) = 0 then
      return query select 'unchanged'::text, null::timestamptz;
      return;
    end if;
    insert into public.practice_area_presentations (practice_area_id, summary, examples)
    values (p_practice_area_id, p_summary, p_examples)
    returning * into v_after;
    perform public.configuration_audit(
      v_staff, 'practice_area_presentation.changed', 'practice_area', p_practice_area_id,
      null,
      jsonb_build_object('summary', v_after.summary, 'examples', to_jsonb(v_after.examples)),
      null
    );
    return query select 'created'::text, v_after.updated_at;
    return;
  end if;
  if p_expected_updated_at is null or p_expected_updated_at is distinct from v_before.updated_at then
    return query select 'conflict'::text, null::timestamptz;
    return;
  end if;
  if v_before.summary is not distinct from p_summary and v_before.examples = p_examples then
    return query select 'unchanged'::text, v_before.updated_at;
    return;
  end if;
  update public.practice_area_presentations as p
  set summary = p_summary,
      examples = p_examples
  where p.practice_area_id = p_practice_area_id
  returning p.* into v_after;
  perform public.configuration_audit(
    v_staff, 'practice_area_presentation.changed', 'practice_area', p_practice_area_id,
    jsonb_build_object('summary', v_before.summary, 'examples', to_jsonb(v_before.examples)),
    jsonb_build_object('summary', v_after.summary, 'examples', to_jsonb(v_after.examples)),
    null
  );
  return query select 'applied'::text, v_after.updated_at;
end;
$function$;

-- ---------------------------------------------------------------------------
-- The public read (anon and authenticated).
-- ---------------------------------------------------------------------------

create function public.public_practice_area_presentations()
returns table (practice_area_id uuid, summary text, examples text[])
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $function$
  select x.practice_area_id, x.summary, x.examples
  from (
    select
      a.id as practice_area_id,
      a.name as name,
      public.discovery_presentable_text(p.summary) as summary,
      coalesce(
        (
          select array_agg(e.example order by e.n)
          from unnest(p.examples) with ordinality as e(example, n)
          where public.discovery_presentable_text(e.example) is not null
        ),
        '{}'::text[]
      ) as examples
    from public.practice_area_presentations as p
    join public.practice_areas as a on a.id = p.practice_area_id
    where a.active
  ) as x
  where x.summary is not null or cardinality(x.examples) > 0
  order by x.name collate "C", x.practice_area_id
  limit 200;
$function$;

-- ---------------------------------------------------------------------------
-- Function privileges.
-- ---------------------------------------------------------------------------

revoke all on function public.practice_area_examples_valid(text[])
  from public, anon, authenticated, service_role;
revoke all on function public.practice_area_presentations_guard()
  from public, anon, authenticated, service_role;
revoke all on function public.staff_set_practice_area_presentation(uuid, timestamptz, text, text[])
  from public, anon, authenticated, service_role;
grant execute on function public.staff_set_practice_area_presentation(uuid, timestamptz, text, text[]) to authenticated;
revoke all on function public.public_practice_area_presentations()
  from public, anon, authenticated, service_role;
grant execute on function public.public_practice_area_presentations() to anon, authenticated;

-- ---------------------------------------------------------------------------
-- Comments.
-- ---------------------------------------------------------------------------

comment on table public.practice_area_presentations is
  'DEV-001 (PASS6-SPEC section 1.3): the owner''s home page copy for one practice area: a one-line summary and up to four example situations (public copy, no personal data). Read by holders of the global manage_jurisdiction_configuration grant; written only through staff_set_practice_area_presentation (audited); never deleted; nothing seeded.';
comment on function public.practice_area_examples_valid(text[]) is
  'DEV-001 (internal): at most 4 distinct examples, none null, each 3 to 120 characters of professional text.';
comment on function public.staff_set_practice_area_presentation(uuid, timestamptz, text, text[]) is
  'DEV-001 (staff, aal2, global manage_jurisdiction_configuration): sets one practice area''s home page summary and examples at the version the caller saw (null for the first save); audited as practice_area_presentation.changed. created | applied | unchanged | invalid | denied | not_found | conflict.';
comment on function public.public_practice_area_presentations() is
  'DEV-001 (public): the active practice areas'' home page summaries and examples (at most 200, by name), each through discovery_presentable_text (a banned claim is withheld); an area left with neither is not answered. Persists nothing.';
