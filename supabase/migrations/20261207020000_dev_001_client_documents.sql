-- DEV-001 engineering program (WI-P2-DEV-001-ENGINEERING-PROGRAM, DEC-20261125-DEV-001-ENGINEERING-PROGRAM): the
-- client's documents across their Consultations, for the client account's Documents page (pass 9; PASS3 REC-5: the
-- attorney has /attorney/documents over attorney_documents, the client has no list across Consultations).
--
-- Each Consultation's documents are answered by consultation_documents(p_consultation_id) (20261126050000), which
-- needs the Consultation's id; the client has no read of their documents across Consultations.
--
-- Added: public.client_documents() (authenticated only; language sql, stable, security definer, the pinned search_path
-- pg_catalog, pg_temp; no argument). The mirror of attorney_documents (20261127170000) for the client: the current
-- document versions the client may see across the Consultations of the caller's own Client Profile, each by
-- consultation_documents' own rule and with its own values (uploaded by the client, or shared with the client by the
-- latest consultation grant), newest first (by creation instant, then Document id), at most 201 (the 200 the page shows
-- and the one that says more exist). Columns, as attorney_documents answers them: the Consultation and Document ids,
-- the version label, the declared type and size, the creation instant, who uploaded it (client or attorney), whether
-- the client did, the sharing state and whether it can be opened now.
-- - Authorization: exactly that of consultation_documents for the client (communication_reader: an active User who is
--   the Consultation's client; aal1 suffices, as for every client read), over the Consultations whose Client Profile
--   belongs to the caller. An unknown caller, a User that is not active, a caller without a Client Profile (an
--   attorney, staff) and anon or service_role (no EXECUTE) get nothing. No argument names a record, so a guessed
--   identifier can never name someone else's.
-- - Left out: the storage bucket and path, the content and its digest, the Resource id, the lineage and any earlier
--   version, and every name or detail of the attorney. Opening, downloading, sharing and revoking stay on each
--   Consultation's page, which decides them again; nothing here opens or changes anything.
--
-- No relation, column, constraint, index, trigger, policy, type, policy type, capability code, seed or default is
-- added or changed, and no existing function is replaced, dropped or altered.
--
-- Rollback is forward-only: a separately authorized corrective migration may drop the function; it writes nothing.

create function public.client_documents()
returns table (
  consultation_id uuid,
  document_id uuid,
  version_label text,
  mime_type text,
  byte_size bigint,
  created_at timestamptz,
  uploaded_by text,
  mine boolean,
  sharing text,
  accessible boolean
)
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $function$
  select
    c.id,
    d.document_id,
    d.version_label,
    d.mime_type,
    d.byte_size,
    d.created_at,
    d.uploaded_by,
    d.mine,
    d.sharing,
    d.accessible
  from public.users as u
  join public.client_profiles as cp on cp.user_id = u.id
  join public.consultations as c on c.client_id = cp.id
  cross join lateral public.consultation_documents(c.id) as d
  where u.auth_user_id = auth.uid()
    and u.account_state = 'active'
  order by d.created_at desc, d.document_id desc
  limit 201;
$function$;

revoke all on function public.client_documents() from public, anon, authenticated, service_role;
grant execute on function public.client_documents() to authenticated;

comment on function public.client_documents() is
  'DEV-001 client Documents page (pass 9): the current document versions the caller may see across their own Client Profile''s Consultations, by consultation_documents'' own rule and values (uploaded by the client, or shared with the client), newest first, at most 201: the Consultation and Document ids, version label, declared type and size, creation instant, uploader, whether the client uploaded it, sharing state and whether it can be opened now; no storage path or content; the authorization of consultation_documents for the client (an active User, aal1 suffices); authenticated only.';
