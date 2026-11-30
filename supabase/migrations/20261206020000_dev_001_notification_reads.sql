-- DEV-001 engineering program (WI-P2-DEV-001-ENGINEERING-PROGRAM, DEC-20261125-DEV-001-ENGINEERING-PROGRAM): the
-- per-notification read marker, for the unread count on the notification bell (pass 8; the owner's UI/UX design,
-- Main.dc.html cx-bell and its badge; PASS3 NOT-1).
--
-- An in-app Notification is created delivered and may later be acknowledged when it requires it (MVP-001 S10); it is
-- never "read", so no count of new notifications could be answered truthfully. The marker lives in its own relation:
-- the Notification row, its lifecycle trigger, its states (delivered, acknowledged) and its acknowledgement are not
-- touched, and neither is any S10 function.
--
-- Added:
-- - public.notification_reads: one row per in-app Notification its recipient has seen in the notification center
--   (notification_id, the primary key and a foreign key restricting update and delete; read_at). Guarded for every
--   role: only an in-app Notification can be marked, a marker is never changed or removed, and the relation is never
--   truncated. Row security on with no policy, and every privilege revoked from public, anon, authenticated and
--   service_role: no API role reads or writes it directly.
-- - notification_reads_guard (internal trigger function, security invoker, executable by no API role): the guard
--   above.
-- - notification_mark_read(p_notification_ids uuid[]) (authenticated only; volatile, security definer, the pinned
--   search_path pg_catalog, pg_temp, a 3-second lock timeout): marks read the caller's own in-app Notifications among
--   at most 100 given ids. The caller is the notification center's own (notification_caller, unchanged: an active
--   User; aal2 for a User holding an Attorney or Staff Profile), its User locked FOR SHARE first
--   (lock_current_active_user), as notification_acknowledge does. Another User's Notification, an email Notification
--   and an unknown id write nothing; marking again writes nothing (idempotent). One row: marked, the number of markers
--   this call wrote. No row (nothing written) for a caller the center would not answer, a null or multi-dimensional
--   array, or more than 100 ids. A read marker is a display convenience of the recipient's own center, not an audited
--   business event (the acknowledgement stays the audited one), so nothing is audited.
-- - notification_unread_count() (authenticated only; stable, security definer, the pinned search_path): one row,
--   unread_count, the number of the caller's newest 100 in-app Notifications (exactly the notification center's own
--   window and order) without a marker; no row for a caller the center would not answer.
-- No existing relation, column, constraint, trigger, policy, function, policy type, capability or seed is added or
-- changed beyond the foreign key's own internal triggers on notifications.
--
-- Rollback is forward-only: a separately authorized corrective migration may drop the two functions, the relation and
-- its guard; no existing row is changed by anything here.

-- ---------------------------------------------------------------------------
-- The relation.
-- ---------------------------------------------------------------------------

create table public.notification_reads (
  notification_id uuid primary key,
  read_at timestamptz not null default statement_timestamp(),
  constraint notification_reads_notification_id_fkey
    foreign key (notification_id)
    references public.notifications (id)
    on update restrict
    on delete restrict
);

alter table public.notification_reads enable row level security;

create function public.notification_reads_guard()
returns trigger
language plpgsql
security invoker
set search_path = pg_catalog, pg_temp
as $function$
begin
  if tg_op <> 'INSERT' then
    raise exception 'a notification read marker is never changed or removed'
      using errcode = '55000';
  end if;
  if not exists (
    select 1
    from public.notifications as n
    where n.id = new.notification_id
      and n.channel = 'in_app'
  ) then
    raise exception 'only an in-app Notification is marked read'
      using errcode = '23514';
  end if;
  return new;
end;
$function$;

create trigger notification_reads_guard
before insert or update or delete on public.notification_reads
for each row
execute function public.notification_reads_guard();

create trigger notification_reads_no_truncate
before truncate on public.notification_reads
for each statement
execute function public.notification_reads_guard();

revoke all on table public.notification_reads from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- The recipient's mark and count (authenticated only).
-- ---------------------------------------------------------------------------

create function public.notification_mark_read(p_notification_ids uuid[])
returns table (marked integer)
language plpgsql
volatile
security definer
set search_path = pg_catalog, pg_temp
set lock_timeout = '3s'
as $function$
declare
  v_user uuid;
  v_marked integer;
begin
  if p_notification_ids is null
     or coalesce(array_ndims(p_notification_ids), 1) <> 1
     or cardinality(p_notification_ids) > 100 then
    return;
  end if;
  v_user := public.lock_current_active_user();
  if v_user is null or public.notification_caller() is distinct from v_user then
    return;
  end if;
  insert into public.notification_reads (notification_id)
  select n.id
  from public.notifications as n
  where n.id = any (p_notification_ids)
    and n.recipient_user_id = v_user
    and n.channel = 'in_app'
  on conflict (notification_id) do nothing;
  get diagnostics v_marked = row_count;
  return query select v_marked;
end;
$function$;

create function public.notification_unread_count()
returns table (unread_count integer)
language plpgsql
stable
security definer
set search_path = pg_catalog, pg_temp
as $function$
declare
  v_user uuid;
begin
  v_user := public.notification_caller();
  if v_user is null then
    return;
  end if;
  return query
    select count(*)::integer
    from (
      select n.id
      from public.notifications as n
      where n.recipient_user_id = v_user
        and n.channel = 'in_app'
      order by n.created_at desc, n.id desc
      limit 100
    ) as shown
    where not exists (
      select 1 from public.notification_reads as r where r.notification_id = shown.id
    );
end;
$function$;

-- ---------------------------------------------------------------------------
-- Function privileges.
-- ---------------------------------------------------------------------------

revoke all on function public.notification_reads_guard() from public, anon, authenticated, service_role;
revoke all on function public.notification_mark_read(uuid[]) from public, anon, authenticated, service_role;
grant execute on function public.notification_mark_read(uuid[]) to authenticated;
revoke all on function public.notification_unread_count() from public, anon, authenticated, service_role;
grant execute on function public.notification_unread_count() to authenticated;

-- ---------------------------------------------------------------------------
-- Comments.
-- ---------------------------------------------------------------------------

comment on table public.notification_reads is
  'DEV-001 notification bell (pass 8): one read marker per in-app Notification its recipient has seen in the notification center; set once by notification_mark_read, never changed, removed or truncated; no API role reads or writes it directly.';
comment on function public.notification_reads_guard() is
  'DEV-001 (internal trigger): only an in-app Notification is marked read; a marker is never changed or removed; the relation is never truncated.';
comment on function public.notification_mark_read(uuid[]) is
  'DEV-001 notification bell (pass 8): marks read the caller''s own in-app Notifications among at most 100 given ids (the notification center''s caller: aal2 for a User holding an Attorney or Staff Profile); anyone else''s, an email Notification or an unknown id writes nothing; idempotent; one row with the number of markers written, none when the call is not admitted; authenticated only.';
comment on function public.notification_unread_count() is
  'DEV-001 notification bell (pass 8): one row, the number of the caller''s newest 100 in-app Notifications (the notification center''s window) without a read marker; none for a caller the center would not answer; authenticated only.';
