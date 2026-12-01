-- DEV-001 engineering program (WI-P2-DEV-001-ENGINEERING-PROGRAM, DEC-20261125-DEV-001-ENGINEERING-PROGRAM): a
-- corrected licence that keeps the same licence number (release 5, pass 16d; the owner's decision of 2026-12-01: "A
-- corrected licence may retain the same licence number, provided the correction is appropriately reviewed and
-- historical records are preserved.").
--
-- Until now the P1 unique key of public.licenses (unique (jurisdiction_id, license_number), constraint
-- licenses_jurisdiction_id_license_number_key, exact text: no normalization) kept the slot of a claim the applicant
-- withdrew after review staff flagged it (20261210020000), so a corrected claim with the same jurisdiction and number
-- was refused (attorney_replace_flagged_license answered conflict). From now on a withdrawn licence claim is marked on
-- its own row and leaves the unique key; the corrected claim is a new claim with no evidence, so review staff verify
-- it like any new claim (the review), and the withdrawn claim, its evidence, its withdrawal row and their audit events
-- stay exactly as recorded (the history). Only the attorney who holds the withdrawn claim may reuse its number:
-- exclusivity between attorneys is unchanged, withdrawn claims included.
--
-- Added to public.licenses:
-- - withdrawn_at timestamptz (nullable; no default): the instant of the claim's withdrawal, set only by the
--   withdrawal path (attorney_flagged_claim_withdraw, below) in the transaction that records its
--   attorney_claim_withdrawals row, with the same instant. Backfilled from the existing withdrawal rows by the
--   migration's last statement (the backfill, below).
-- - trigger licenses_withdrawal_guard (before insert or update; public.license_withdrawal_guard, security invoker):
--   a claim is never recorded withdrawn (an insert with withdrawn_at answers 55000); a withdrawn claim is history and
--   never changes again (any update answers 55000, so withdrawn_at is written once and never cleared or changed); the
--   withdrawal changes withdrawn_at only (any other column changed with it answers 55000) and keeps the claim's
--   updated_at as it was (the claim's own version is not a new version of the claim). For every role.
-- - constraint triggers licenses_withdrawal_recorded (after update of withdrawn_at) and
--   attorney_claim_withdrawals_license_marked (after insert of a licence withdrawal), deferrable initially deferred
--   (public.license_withdrawal_recorded, security definer, so the check reads every row whoever commits): at commit, a
--   licence marked withdrawn has its attorney_claim_withdrawals row with the same instant, and a licence withdrawal
--   row has its licence marked with the same instant; otherwise the transaction fails (55000). With the guard and the
--   immutable withdrawal rows, withdrawn_at is set exactly once, in the transaction of the withdrawal, and never
--   without one.
-- - the unique index licenses_jurisdiction_license_number_unwithdrawn_key on (jurisdiction_id, license_number) where
--   withdrawn_at is null (the P1 key's columns and exact text, without the withdrawn claims), and the plain index
--   licenses_jurisdiction_license_number_idx on (jurisdiction_id, license_number) (every claim, withdrawn included:
--   the P1 key's index coverage, which the exclusivity check reads). Two claims that are not withdrawn still never
--   share a jurisdiction and number, whoever holds them.
-- - trigger licenses_number_exclusivity (before insert or update of attorney_id, jurisdiction_id, license_number;
--   public.license_number_exclusivity, security definer): a claim whose jurisdiction and number (exact text, as the
--   P1 key) equal those of any claim of another Attorney Profile, withdrawn or not, answers unique_violation (23505),
--   as the P1 key did, so every claim write keeps answering conflict for it. Race safety: the check first takes the
--   transaction-scoped advisory lock of that jurisdiction and number (pg_advisory_xact_lock(hashtext('license-number|'
--   || jurisdiction || '|' || number), 7320)), so two writes of the same jurisdiction and number serialize; under READ
--   COMMITTED (every API request) the check then reads with a new snapshot that sees whatever the other write
--   committed (including a claim inserted and withdrawn in one transaction, which the unique index never sees). Under
--   REPEATABLE READ or SERIALIZABLE the transaction's snapshot may be older than the lock and miss a claim committed
--   meanwhile (the serializable checks do not cover a write made at READ COMMITTED), so a claim write at either level
--   is refused with feature_not_supported (0A000) instead of deciding on it: not serialization_failure (40001), which
--   clients retry and which would fail again on every retry at that level; the error's hint says to write at READ
--   COMMITTED. Two claims that are not withdrawn are also kept apart by the unique index, whatever the isolation level.
-- Dropped: the P1 unique constraint licenses_jurisdiction_id_license_number_key (its rule is kept, withdrawn claims
-- aside, by the two indexes and the trigger above).
--
-- The backfill: each licence claim withdrawn before this migration (one with an attorney_claim_withdrawals row) is
-- marked with that row's instant by the migration's last statement, after every DDL statement on public.licenses. An
-- update of licenses queues the deferred constraint-trigger events of licenses_withdrawal_recorded (below) and
-- licenses_decision_review (20261124030000), and while they are pending PostgreSQL refuses CREATE INDEX and ALTER
-- TABLE on licenses in the same transaction; so the index, constraint and trigger statements come first, and the
-- migration applies in one transaction whether or not withdrawals exist. The backfill changes withdrawn_at only, so
-- licenses_withdrawal_guard admits it as it admits a withdrawal (updated_at kept), licenses_number_exclusivity and
-- licenses_rejoin_detection (which watch other columns) do not fire, and at commit licenses_withdrawal_recorded finds
-- each marked claim's withdrawal row at the same instant. licenses_decision_review fires on every update of a licence
-- row, so at commit it re-derives the open matters (at most 1000) of each attorney whose claim is backfilled with the
-- eligibility engine, which does not read withdrawn_at and is unchanged here: it opens an eligibility_change_review
-- (audited, system actor) only for an open matter for which that attorney is already not eligible and none is open,
-- as any other change of that attorney's licence rows would, and changes no Request, Consultation, Booking or payment.
--
-- For later migrations: licenses_withdrawal_guard refuses any update of a withdrawn claim, for every role, so a
-- migration that updates every licence row must skip the withdrawn ones (where withdrawn_at is null). As for every
-- trigger-enforced rule in this schema, a session of the table owner (or a superuser) in replica mode
-- (session_replication_role = replica) or with these triggers disabled (alter table ... disable trigger) fires none of
-- them, so it bypasses the guard, the exclusivity check and the withdrawal checks (the unique index still holds); no
-- API role can do either.
--
-- Rejoin detection (attorney_rejoin_detect, 20261210020000) is unchanged: it compares claims of different profiles
-- only, so a profile's reuse of its own withdrawn number matches nothing, and an exact duplicate of another profile's
-- number (a removed profile's included) is still refused before any claim is written, as by the P1 key; the
-- normalized variants it detects are unchanged. The eligibility engine is unchanged: it reads every licence row, and a
-- withdrawn claim's latest evidence records a discrepancy and takes no further evidence, so it never passes.
--
-- Replaced forward (signature, language, volatility, security mode, search_path, lock timeout, owner and privileges
-- kept; each body copied byte-for-byte from its latest definition, 20261210020000, with only the marked DEV-001 release
-- 5 lines added; both comments restated below):
-- - attorney_flagged_claim_withdraw: a licence withdrawal marks the licence's withdrawn_at (or, when the correction
--   below has marked it already in this transaction, takes that instant) and records the withdrawal row with the same
--   instant, which its audit event states as before (after_snapshot withdrawn_at). The audit event is recorded at that
--   instant (occurred_at), as before, except after a correction's mark, when it is recorded as it is written, so it
--   still follows the corrected claim's attorney_claim_recorded event. Insurance withdrawals are unchanged.
-- - attorney_replace_flagged_license: the flagged claim is marked withdrawn before the corrected claim is inserted,
--   inside the insert's own exception block (a refused insert, conflict or invalid, undoes the mark with it), so the
--   corrected claim may keep the same jurisdiction and number; the corrected claim, its attorney_claim_recorded audit
--   event (reason applicant_correction), the withdrawal row naming it and the attorney_claim_withdrawn audit event
--   follow as before, in one transaction. Every outcome and refusal is unchanged; a jurisdiction and number held by
--   another attorney, or by another of the caller's own claims that is not withdrawn, is still a conflict.
--
-- Insurance claims have no comparable key (public.insurance_records has no unique constraint or index besides its
-- primary key), so nothing changes for them.
--
-- No relation, policy, type, policy type, capability code, seed or default is added or changed, no table privilege
-- changes (authenticated reads the new column under the licences' own row policy) and no other function is replaced,
-- dropped or altered.
--
-- Rollback is forward-only: a separately authorized corrective migration may restore the two earlier function bodies
-- and drop the triggers, their functions and the two indexes; the P1 unique constraint can be added back only while no
-- withdrawn claim shares a jurisdiction and number with another claim. withdrawn_at, the withdrawal rows, every claim,
-- evidence item and audit event stay as recorded.

-- ---------------------------------------------------------------------------
-- The withdrawal marker.
-- ---------------------------------------------------------------------------

alter table public.licenses
  add column withdrawn_at timestamptz;

-- A claim is recorded unwithdrawn; a withdrawn claim never changes again; the withdrawal changes withdrawn_at only
-- and keeps the claim's updated_at (it runs after licenses_set_updated_at, by name). For every role.
create function public.license_withdrawal_guard()
returns trigger
language plpgsql
security invoker
set search_path = pg_catalog, pg_temp
as $function$
begin
  if tg_op = 'INSERT' then
    if new.withdrawn_at is not null then
      raise exception 'public.licenses: a licence claim is recorded unwithdrawn; only its withdrawal marks it'
        using errcode = '55000';
    end if;
    return new;
  end if;
  if old.withdrawn_at is not null then
    raise exception 'public.licenses: a withdrawn licence claim is history and is never changed'
      using errcode = '55000';
  end if;
  if new.withdrawn_at is not null then
    if (pg_catalog.to_jsonb(new) - 'withdrawn_at' - 'updated_at')
       is distinct from (pg_catalog.to_jsonb(old) - 'withdrawn_at' - 'updated_at') then
      raise exception 'public.licenses: a withdrawal changes withdrawn_at only'
        using errcode = '55000';
    end if;
    new.updated_at := old.updated_at;
  end if;
  return new;
end;
$function$;

create trigger licenses_withdrawal_guard
before insert or update on public.licenses
for each row
execute function public.license_withdrawal_guard();

-- At commit: a licence marked withdrawn has its withdrawal row, and a licence withdrawal row its marked licence, with
-- the same instant.
create function public.license_withdrawal_recorded()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $function$
declare
  v_license uuid;
begin
  if tg_table_name = 'licenses' then
    v_license := new.id;
  else
    v_license := new.license_id;
  end if;
  if not exists (
    select 1
    from public.licenses as l
    join public.attorney_claim_withdrawals as w on w.license_id = l.id
    where l.id = v_license
      and l.withdrawn_at is not null
      and w.withdrawn_at = l.withdrawn_at
  ) then
    raise exception 'public.licenses: a licence claim is marked withdrawn exactly when its withdrawal is recorded, at the same instant'
      using errcode = '55000';
  end if;
  return null;
end;
$function$;

create constraint trigger licenses_withdrawal_recorded
after update of withdrawn_at on public.licenses
deferrable initially deferred
for each row
when (new.withdrawn_at is not null)
execute function public.license_withdrawal_recorded();

create constraint trigger attorney_claim_withdrawals_license_marked
after insert on public.attorney_claim_withdrawals
deferrable initially deferred
for each row
when (new.license_id is not null)
execute function public.license_withdrawal_recorded();

-- ---------------------------------------------------------------------------
-- The licence key without the withdrawn claims, and exclusivity between attorneys.
-- ---------------------------------------------------------------------------

-- No claim is marked yet (the backfill comes last), so the partial index first holds every claim, which the P1 key
-- keeps unique.
create unique index licenses_jurisdiction_license_number_unwithdrawn_key
  on public.licenses (jurisdiction_id, license_number)
  where withdrawn_at is null;

create index licenses_jurisdiction_license_number_idx
  on public.licenses (jurisdiction_id, license_number);

-- A jurisdiction and number (exact text) belong to one Attorney Profile, withdrawn claims included.
create function public.license_number_exclusivity()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $function$
begin
  if pg_catalog.current_setting('transaction_isolation') in ('repeatable read', 'serializable') then
    raise exception 'public.licenses: a licence claim is written under READ COMMITTED only'
      using errcode = '0A000',
        detail = 'The licence number exclusivity check decides on a fresh read taken after its advisory lock, which a REPEATABLE READ or SERIALIZABLE transaction does not take.',
        hint = 'Write the licence claim in a READ COMMITTED transaction (the default); a retry at this isolation level is refused the same way.';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('license-number|' || new.jurisdiction_id::text || '|' || new.license_number), 7320
  );
  if exists (
    select 1
    from public.licenses as l
    where l.jurisdiction_id = new.jurisdiction_id
      and l.license_number = new.license_number
      and l.attorney_id <> new.attorney_id
      and l.id <> new.id
  ) then
    raise exception 'public.licenses: this jurisdiction and licence number belong to another attorney profile'
      using errcode = '23505';
  end if;
  return new;
end;
$function$;

create trigger licenses_number_exclusivity
before insert or update of attorney_id, jurisdiction_id, license_number on public.licenses
for each row
execute function public.license_number_exclusivity();

alter table public.licenses
  drop constraint licenses_jurisdiction_id_license_number_key;

-- ---------------------------------------------------------------------------
-- The withdrawal and the correction (20261210020000), replaced forward.
-- ---------------------------------------------------------------------------

create or replace function public.attorney_flagged_claim_withdraw(
  p_profile public.attorney_profiles,
  p_kind text,
  p_record_id uuid,
  p_replacement_id uuid
)
returns void
language plpgsql
volatile
security invoker
set search_path = pg_catalog, pg_temp
as $function$
declare
  v_time timestamptz := clock_timestamp();
  v_jurisdiction uuid;
  v_id uuid;
  -- DEV-001 release 5 (pass 16d): the licence's withdrawal marker, when the correction set it first, and the instant
  -- the audit event is recorded (the withdrawal's own instant, or now when the correction marked the claim first, so
  -- the event still follows the corrected claim's attorney_claim_recorded event).
  v_marked timestamptz;
  v_recorded timestamptz;
begin
  if p_kind = 'license' then
    select l.jurisdiction_id into v_jurisdiction from public.licenses as l where l.id = p_record_id;
    -- DEV-001 release 5 (pass 16d): the licence leaves the licence key, marked with the withdrawal's instant.
    select l.withdrawn_at into v_marked from public.licenses as l where l.id = p_record_id;
    if v_marked is null then
      update public.licenses as l set withdrawn_at = v_time where l.id = p_record_id;
    else
      v_time := v_marked;
    end if;
  else
    select i.jurisdiction_id into v_jurisdiction from public.insurance_records as i where i.id = p_record_id;
  end if;
  -- DEV-001 release 5 (pass 16d).
  v_recorded := case when v_marked is null then v_time else clock_timestamp() end;
  insert into public.attorney_claim_withdrawals (
    attorney_id, license_id, insurance_record_id, replacement_license_id, replacement_insurance_record_id,
    withdrawn_at
  ) values (
    p_profile.id,
    case when p_kind = 'license' then p_record_id end,
    case when p_kind = 'insurance' then p_record_id end,
    case when p_kind = 'license' then p_replacement_id end,
    case when p_kind = 'insurance' then p_replacement_id end,
    v_time
  )
  returning id into v_id;
  insert into public.audit_events (
    actor_user_id, actor_type, action_code, resource_type, resource_id,
    before_snapshot, after_snapshot, reason_code, policy_references,
    jurisdiction_id, occurred_at
  ) values (
    p_profile.user_id, 'attorney', 'attorney_claim_withdrawn',
    case when p_kind = 'license' then 'license' else 'insurance_record' end, p_record_id,
    jsonb_build_object('withdrawn', false),
    jsonb_build_object(
      'withdrawn', true,
      'withdrawal_id', v_id,
      'withdrawn_at', v_time,
      'replacement_id', p_replacement_id
    ),
    case when p_replacement_id is null then 'applicant_withdrawal' else 'applicant_correction' end,
    -- DEV-001 release 5 (pass 16d): recorded at v_recorded (before: v_time).
    null, v_jurisdiction, v_recorded
  );
end;
$function$;

create or replace function public.attorney_replace_flagged_license(
  p_license_id uuid,
  p_expected_updated_at timestamptz,
  p_jurisdiction_id uuid,
  p_license_number text,
  p_license_type text,
  p_effective_from date,
  p_effective_until date
)
returns text
language plpgsql
volatile
security definer
set search_path = pg_catalog, pg_temp
set lock_timeout = '3s'
as $function$
declare
  v_profile public.attorney_profiles;
  v_check text;
  v_after public.licenses;
begin
  if p_license_id is null
     or p_expected_updated_at is null
     or p_jurisdiction_id is null
     or p_license_number is null
     or not public.professional_text_within(p_license_number, 64)
     or not public.professional_text_within(p_license_type, 80)
     or (p_effective_from is not null and p_effective_until is not null
         and p_effective_until < p_effective_from) then
    return 'invalid';
  end if;
  v_profile := public.lock_current_attorney_profile(false);
  if v_profile.id is null
     or v_profile.profile_state in ('suspended', 'removed') then
    return 'denied';
  end if;
  if v_profile.profile_state <> 'applicant' then
    return 'locked';
  end if;
  v_check := public.attorney_flagged_claim_lock(v_profile.id, 'license', p_license_id, p_expected_updated_at);
  if v_check <> 'ok' then
    return v_check;
  end if;
  begin
    -- DEV-001 release 5 (pass 16d): the flagged claim leaves the licence key first, so the corrected claim may keep
    -- its jurisdiction and number; a refused insert undoes the mark with it, and attorney_flagged_claim_withdraw below
    -- records the withdrawal with this instant.
    update public.licenses as l set withdrawn_at = clock_timestamp() where l.id = p_license_id;
    insert into public.licenses (
      id, attorney_id, jurisdiction_id, license_number, license_type,
      effective_from, effective_until
    ) values (
      gen_random_uuid(), v_profile.id, p_jurisdiction_id, p_license_number,
      p_license_type, p_effective_from, p_effective_until
    )
    returning * into v_after;
  exception
    when unique_violation then
      return 'conflict';
    when foreign_key_violation or check_violation then
      return 'invalid';
  end;
  insert into public.audit_events (
    actor_user_id, actor_type, action_code, resource_type, resource_id,
    before_snapshot, after_snapshot, reason_code, policy_references,
    jurisdiction_id, occurred_at
  ) values (
    v_profile.user_id, 'attorney', 'attorney_claim_recorded',
    'license', v_after.id,
    null,
    jsonb_build_object(
      'jurisdiction_id', v_after.jurisdiction_id,
      'license_number', v_after.license_number,
      'license_type', v_after.license_type,
      'effective_from', v_after.effective_from,
      'effective_until', v_after.effective_until
    ),
    'applicant_correction', null, v_after.jurisdiction_id, clock_timestamp()
  );
  perform public.attorney_flagged_claim_withdraw(v_profile, 'license', p_license_id, v_after.id);
  return 'applied';
end;
$function$;

-- ---------------------------------------------------------------------------
-- Function privileges and comments.
-- ---------------------------------------------------------------------------

revoke all on function public.license_withdrawal_guard()
  from public, anon, authenticated, service_role;
revoke all on function public.license_withdrawal_recorded()
  from public, anon, authenticated, service_role;
revoke all on function public.license_number_exclusivity()
  from public, anon, authenticated, service_role;

comment on column public.licenses.withdrawn_at is
  'DEV-001 release 5 (pass 16d): the instant the attorney withdrew this claim after review staff flagged it, set once by the withdrawal in the transaction that records its attorney_claim_withdrawals row (the same instant); null for a claim on file. A withdrawn claim is history: it never changes again and leaves the licence key.';
comment on index public.licenses_jurisdiction_license_number_unwithdrawn_key is
  'DEV-001 release 5 (pass 16d): the P1 licence key (jurisdiction and exact licence number) over the claims that are not withdrawn.';
comment on index public.licenses_jurisdiction_license_number_idx is
  'DEV-001 release 5 (pass 16d): every claim by jurisdiction and exact licence number, withdrawn included (the exclusivity check''s read).';
comment on function public.license_withdrawal_guard() is
  'DEV-001 release 5 (pass 16d; trigger): a licence claim is recorded unwithdrawn, a withdrawn claim never changes again (withdrawn_at is written once), and the withdrawal changes withdrawn_at only and keeps updated_at; for every role. Executable by no API role.';
comment on function public.license_withdrawal_recorded() is
  'DEV-001 release 5 (pass 16d; deferred constraint trigger): at commit a licence marked withdrawn has its attorney_claim_withdrawals row and a licence withdrawal row its marked licence, with the same instant. Executable by no API role.';
comment on function public.license_number_exclusivity() is
  'DEV-001 release 5 (pass 16d; trigger): a jurisdiction and exact licence number belong to one Attorney Profile, withdrawn claims included (unique_violation otherwise), checked under the transaction advisory lock of that jurisdiction and number with a fresh READ COMMITTED read; a write under REPEATABLE READ or SERIALIZABLE is refused with feature_not_supported (0A000, not a retryable serialization failure). Executable by no API role.';
comment on function public.attorney_flagged_claim_withdraw(public.attorney_profiles, text, uuid, uuid) is
  'DEV-001 release 5 (internal): records a locked claim''s withdrawal with its optional replacement and its attorney_claim_withdrawn audit event (pass 16d: a licence is marked withdrawn with the same instant, the instant the correction marked it when it did). Executable by no API role.';
comment on function public.attorney_replace_flagged_license(uuid, timestamptz, uuid, text, text, date, date) is
  'DEV-001 release 5: the caller''s own applicant-stage Attorney Profile at aal2 replaces one of its own flagged licence claims with a corrected claim (pass 16d: the flagged claim is marked withdrawn first, so the corrected claim may keep the same jurisdiction and number; then a new licence row under the claim write''s rules, with no evidence, for review staff to verify, then the withdrawal of the flagged one), atomically and audited; the flagged claim''s content and its evidence stay unchanged. Outcomes: applied, invalid, denied, locked, conflict.';

-- ---------------------------------------------------------------------------
-- The backfill: the licence claims withdrawn so far. The last statement of this migration.
-- ---------------------------------------------------------------------------

-- Each licence claim withdrawn before this migration is marked with its withdrawal row's instant (withdrawn_at only;
-- licenses_withdrawal_guard keeps its updated_at). The update queues deferred constraint-trigger events on
-- public.licenses (licenses_withdrawal_recorded, licenses_decision_review), which would refuse any later CREATE INDEX
-- or ALTER TABLE on licenses in this transaction, so nothing follows it; the events run at commit.
update public.licenses as l
set withdrawn_at = w.withdrawn_at
from public.attorney_claim_withdrawals as w
where w.license_id = l.id
  and l.withdrawn_at is null;
