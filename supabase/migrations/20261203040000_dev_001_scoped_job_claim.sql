-- DEV-001 engineering program (WI-P2-DEV-001-ENGINEERING-PROGRAM, DEC-20261125-DEV-001-ENGINEERING-PROGRAM): action-scoped
-- immediate job processing (pass 5; the owner's approval of 2026-11-29 of action-specific job processing).
--
-- Functions only. No relation, column, policy type, policy, capability code, lifecycle state, constraint, index, seed,
-- default or grant on a relation is added or changed, and no existing function is replaced, dropped or altered:
-- job_claim, job_complete, job_fail, the lease, the backoff (decided by job_fail), the one open job per subject, the
-- idempotency key (rosuno-job-<job id>), escalation and the sweeper are exactly as before.
--
-- A server action that committed a change of one Consultation Request (created, withdrawn, accepted, declined, a
-- payment authorization started) or of one Consultation (joined, started, ended, cancelled, an outcome recorded, a
-- message or document shared) runs that matter's own due jobs inline before it answers, instead of the oldest due jobs
-- of the whole platform; the general backlog keeps moving through the after-commit drain and the worker route.
--
-- 1. public.operational_job_matter(p_job public.operational_jobs) returns uuid
--    Internal (no API role); language sql, stable, security invoker. The Consultation Request a job serves, from the
--    job's own subject and the committed facts it names, or null:
--    - payment_transaction and payment_refund_request: the Request of the payment (public.payment_of_job, S7);
--    - media_room: the Request of the room's Consultation;
--    - notification: the Request named by a consultation_request.* source event, otherwise the Request of the
--      Consultation the Notification concerns (public.notification_consultation_of, S11);
--    - any other subject: null (such a job is never claimed by scope; the after-commit drain and the worker route
--      still run it).
--
-- 2. public.job_claim_for_matter(p_worker, p_lease_seconds, p_limit, p_scope_type, p_scope_id)
--    The worker claim of job_claim restricted to one matter. Executable by service_role only (the server-only
--    privileged worker credential), security definer with the pinned search_path pg_catalog, pg_temp and a 3 second
--    lock timeout, the same six answer columns as job_claim.
--    - The worker, lease and limit bounds are job_claim's; p_scope_type is consultation_request or consultation and
--      p_scope_id is not null; anything else raises 22023.
--    - The scope resolves to one Request (directly, or through the Consultation's Request); an unknown scope answers
--      no row.
--    - It claims the due pending jobs and expired leases (lazy reclamation) whose matter is that Request and which were
--      created since the Request itself, in job_claim's available_at, created_at, id order, skipping rows another
--      transaction holds (FOR UPDATE SKIP LOCKED), with exactly job_claim's claim body: one more attempt and a lease
--      each; a job whose lease expired on its last allowed attempt is escalated (one system audit event through
--      operational_job_escalate) and not returned.

create function public.operational_job_matter(p_job public.operational_jobs)
returns uuid
language sql
stable
security invoker
set search_path = pg_catalog, pg_temp
as $function$
  select case
    when p_job.subject_type in ('payment_transaction', 'payment_refund_request') then (
      select pt.consultation_request_id
      from public.payment_transactions as pt
      where pt.id = public.payment_of_job(p_job)
    )
    when p_job.subject_type = 'media_room' then (
      select c.consultation_request_id
      from public.media_rooms as m
      join public.consultations as c on c.id = m.consultation_id
      where m.id = p_job.subject_id
    )
    when p_job.subject_type = 'notification' then (
      select case
        when n.source_event_type like 'consultation\_request.%' then n.source_event_id
        else (
          select c.consultation_request_id
          from public.consultations as c
          where c.id = public.notification_consultation_of(n)
        )
      end
      from public.notifications as n
      where n.id = p_job.subject_id
    )
  end;
$function$;

create function public.job_claim_for_matter(
  p_worker text,
  p_lease_seconds integer,
  p_limit integer,
  p_scope_type text,
  p_scope_id uuid
)
returns table (
  job_id uuid,
  job_type text,
  subject_type text,
  subject_id uuid,
  attempt integer,
  max_attempts integer
)
language plpgsql
volatile
security definer
set search_path = pg_catalog, pg_temp
set lock_timeout = '3s'
as $function$
#variable_conflict use_column
declare
  v_job public.operational_jobs;
  v_now timestamptz;
  v_request uuid;
  v_since timestamptz;
begin
  if p_worker is null
     or p_worker collate "C" !~ '^[A-Za-z0-9._:-]{1,64}$'
     or p_lease_seconds is null
     or p_lease_seconds not between 5 and 3600
     or p_limit is null
     or p_limit not between 1 and 50
     or p_scope_type is null
     or p_scope_type not in ('consultation_request', 'consultation')
     or p_scope_id is null then
    raise exception 'invalid operational job claim'
      using errcode = '22023';
  end if;
  if p_scope_type = 'consultation' then
    select c.consultation_request_id into v_request
    from public.consultations as c
    where c.id = p_scope_id;
  else
    v_request := p_scope_id;
  end if;
  select r.id, r.created_at into v_request, v_since
  from public.consultation_requests as r
  where r.id = v_request;
  if not found then
    return;
  end if;
  v_now := clock_timestamp();
  for v_job in
    select j.*
    from public.operational_jobs as j
    where j.state in ('pending', 'running')
      and j.available_at <= v_now
      and j.subject_id is not null
      and j.created_at >= v_since
      and public.operational_job_matter(j) = v_request
    order by j.available_at, j.created_at, j.id
    limit p_limit
    for update of j skip locked
  loop
    if v_job.attempt_count >= v_job.max_attempts then
      perform public.operational_job_escalate(v_job, 'lease_expired', null, 'attempts_exhausted');
      continue;
    end if;
    update public.operational_jobs as j
    set state = 'running',
        locked_at = v_now,
        locked_by = p_worker,
        attempt_count = j.attempt_count + 1,
        available_at = v_now + make_interval(secs => p_lease_seconds),
        last_error_code = case when v_job.state = 'running' then 'lease_expired' else j.last_error_code end,
        last_error_message = case when v_job.state = 'running' then null else j.last_error_message end
    where j.id = v_job.id;
    job_id := v_job.id;
    job_type := v_job.job_type;
    subject_type := v_job.subject_type;
    subject_id := v_job.subject_id;
    attempt := v_job.attempt_count + 1;
    max_attempts := v_job.max_attempts;
    return next;
  end loop;
  return;
end;
$function$;

revoke all on function public.operational_job_matter(public.operational_jobs)
  from public, anon, authenticated, service_role;
revoke all on function public.job_claim_for_matter(text, integer, integer, text, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.job_claim_for_matter(text, integer, integer, text, uuid) to service_role;

comment on function public.operational_job_matter(public.operational_jobs) is
  'DEV-001: internal; the Consultation Request a job serves (payment, media room or notification subject), or null. Executable by no API role.';
comment on function public.job_claim_for_matter(text, integer, integer, text, uuid) is
  'DEV-001: worker claim of one matter (service_role only): job_claim restricted to the due jobs and expired leases of one Consultation Request (or the Request of one Consultation) created since that Request, FOR UPDATE SKIP LOCKED, in available_at, created_at, id order, with job_claim''s lease, attempt and escalation body.';
