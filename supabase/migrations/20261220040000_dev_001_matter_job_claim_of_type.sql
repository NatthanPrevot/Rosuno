-- DEV-001 engineering program (WI-P2-DEV-001-ENGINEERING-PROGRAM, DEC-20261125-DEV-001-ENGINEERING-PROGRAM): release 6
-- staging fixes. The inline drain of a booking's payment step claims only the job that step needs.
--
-- Found on hosted Staging (release 6): "Send request" took about 37 seconds for a scheduled booking and about 11
-- seconds for Talk Now, although the provider's checkout session is created in about one second. The action ran the
-- new Request's due jobs inline twice before it could send the client to the payment page: once after the Request was
-- created (its notifications), and again after the payment attempt started, where job_claim_for_matter
-- (20261203040000_dev_001_scoped_job_claim) took every due job of the Request, the notifications first, and the batch
-- waited for the slowest of them before the checkout session could be read.
--
-- Added: public.job_claim_for_matter_of_type(p_worker, p_lease_seconds, p_limit, p_scope_type, p_scope_id,
-- p_job_type), exactly job_claim_for_matter (the same bounds, the same scope resolution, the same lease, attempt and
-- escalation body, FOR UPDATE SKIP LOCKED, in available_at, created_at, id order, a 3 second lock timeout, security
-- definer with the pinned search_path pg_catalog, pg_temp, executable by service_role only) with one more condition:
-- only jobs of the given job type are claimed. p_job_type must match the operational_jobs job type format
-- (^[a-z][a-z0-9_.]{2,63}$); a null or malformed job type raises 22023 like every other invalid argument.
--
-- Every other job of the Request is still claimed by the after-response drain of that matter, by the general
-- after-commit drain and by the worker route, with the same idempotency key, retries and escalation: nothing is
-- skipped, only taken after the response instead of before it. No relation, column, constraint, index, trigger,
-- policy, type, capability code, seed, default or grant on a relation is added or changed, and no existing function is
-- replaced, dropped or altered.
--
-- Rollback is forward-only: a separately authorized corrective migration may drop the function; the web application
-- then claims the payment step's jobs with job_claim_for_matter as before.

create function public.job_claim_for_matter_of_type(
  p_worker text,
  p_lease_seconds integer,
  p_limit integer,
  p_scope_type text,
  p_scope_id uuid,
  p_job_type text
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
     or p_scope_id is null
     or p_job_type is null
     or p_job_type collate "C" !~ '^[a-z][a-z0-9_.]{2,63}$' then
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
      and j.job_type = p_job_type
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

revoke all on function public.job_claim_for_matter_of_type(text, integer, integer, text, uuid, text)
  from public, anon, authenticated, service_role;
grant execute on function public.job_claim_for_matter_of_type(text, integer, integer, text, uuid, text) to service_role;

comment on function public.job_claim_for_matter_of_type(text, integer, integer, text, uuid, text) is
  'DEV-001: worker claim of one matter''s jobs of one type (service_role only): job_claim_for_matter restricted to jobs of the given job type, with the same bounds, scope, FOR UPDATE SKIP LOCKED order, lease, attempt and escalation body; the payment step claims only its checkout job before it answers.';
