// DEV-001 release 6 staging fixes (D-B, the owner's decision of 2026-12-07:
// require a match). request_create and referral_create_filtered refuse a
// legal matter whose latest saved version does not name a practice area the
// attorney is approved for in the booking's jurisdiction
// (20261220090000_dev_001_booking_matter_match). A proof that books through
// them gives its synthetic legal matter one saved version in one synthetic
// practice area, and the attorney a current approved membership for that area
// in the jurisdiction. Synthetic values only; each statement is idempotent:
// the area and question set are created once, a matter that already has a
// saved version keeps it, an attorney already approved there is not approved
// again, and an id naming no row (a refusal case) adds nothing.

export const BOOKING_MATTER_AREA = "5e0d0b00-0000-4000-8000-00000000d0b1";
export const BOOKING_MATTER_QUESTION_SET =
  "5e0d0b00-0000-4000-8000-00000000d0b2";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

// An area may be named (one the proof already created; the attorney is
// approved for it there unless already approved), else the synthetic one.
export function bookingMatterSql(intake, attorney, jurisdiction, area = null) {
  for (const id of [
    intake,
    attorney,
    jurisdiction,
    area ?? BOOKING_MATTER_AREA,
  ]) {
    if (typeof id !== "string" || !UUID.test(id)) {
      throw new Error(`bookingMatterSql: not a uuid: ${String(id)}`);
    }
  }
  const AREA = area ?? BOOKING_MATTER_AREA;
  return `${area === null ? `insert into public.practice_areas (id, code, name, active) values ('${BOOKING_MATTER_AREA}', 'SYN_BOOKING_MATTER', 'Synthetic booking matter', true) on conflict do nothing;` : ""}
     insert into public.intake_question_sets (id, version_key, definition, published_at) values ('${BOOKING_MATTER_QUESTION_SET}', 'synthetic-booking-matter-v1', '{"schema": "synthetic"}'::jsonb, now() - interval '3650 days') on conflict do nothing;
     insert into public.intake_revisions (intake_id, revision_number, question_set_id, practice_area_id, description, structured_answers)
       select '${intake}', 1, '${BOOKING_MATTER_QUESTION_SET}', '${AREA}', 'Synthetic booking matter', '{}'::jsonb
       where exists (select 1 from public.intakes as i where i.id = '${intake}')
         and not exists (select 1 from public.intake_revisions as r where r.intake_id = '${intake}');
     insert into public.practice_area_authorisations (attorney_id, jurisdiction_id, practice_area_id, status, requested_at, decided_at, effective_from)
       select '${attorney}', '${jurisdiction}', '${AREA}', 'authorised', now() - interval '2 days', now() - interval '1 day', now() - interval '1 day'
       where exists (select 1 from public.attorney_profiles as p where p.id = '${attorney}')
         and exists (select 1 from public.jurisdictions as j where j.id = '${jurisdiction}')
         and not exists (
         select 1 from public.practice_area_authorisations as z
         where z.attorney_id = '${attorney}' and z.jurisdiction_id = '${jurisdiction}'
           and z.practice_area_id = '${AREA}' and z.status = 'authorised'
       );`;
}

// The same for a call that may carry an id that is not one (a refusal
// case): nothing (an empty script) then.
export function bookingMatterSqlIfIds(intake, attorney, jurisdiction) {
  return [intake, attorney, jurisdiction].every(
    (id) => typeof id === "string" && UUID.test(id),
  )
    ? bookingMatterSql(intake, attorney, jurisdiction)
    : "select 1;";
}
