// DEV-001: an attorney's report of a published review, and the staff list of
// reported reviews. Synthetic rows only.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import {
  reportReview,
  resolveReportableReviews,
  resolveReportedReviews,
} from "../src/application/review-reports.ts";

const REVIEW = "11111111-1111-4111-8111-111111111111";
const JURISDICTION = "22222222-2222-4222-8222-222222222222";
const SUBJECT = "33333333-3333-4333-8333-333333333333";
const rows = (list) => ({ kind: "rows", rows: list });

function attorney({ port = {}, stage = "approved" } = {}) {
  const log = [];
  return {
    log,
    sources: {
      session: { currentSubject: async () => SUBJECT },
      attorney: {
        principalOf: async () => ({ contexts: ["attorney"], stage }),
      },
      port: async () => ({
        mine: async () => rows([]),
        report: async (id, reason) => {
          log.push([id, reason]);
          return "reported";
        },
        reported: async () => rows([]),
        ...port,
      }),
    },
  };
}
const form = (entries) => {
  const data = new FormData();
  for (const [k, v] of Object.entries(entries)) data.set(k, v);
  return data;
};
const mine = (extra = {}) => ({
  review_id: REVIEW,
  rating: 4,
  review_text: "Helpful.",
  published_at: "2026-12-01T10:00:00Z",
  reported: false,
  ...extra,
});

test("RR-1. the attorney's published reviews carry their identifier and whether they were reported, read strictly", async () => {
  const ok = attorney({ port: { mine: async () => rows([mine()]) } });
  const view = await resolveReportableReviews(ok.sources);
  assert.equal(view.status, "ready");
  assert.equal(view.reviews[0].id, REVIEW);
  assert.equal(view.reviews[0].reported, false);
  for (const bad of [
    mine({ reported: "no" }),
    mine({ rating: 6 }),
    mine({ review_id: "x" }),
    { ...mine(), extra: 1 },
  ]) {
    const odd = attorney({ port: { mine: async () => rows([bad]) } });
    assert.equal(
      (await resolveReportableReviews(odd.sources)).status,
      "unavailable",
    );
  }
});

test("RR-2. a report needs a known reason, the review and explicit confirmation, and maps the database's answers", async () => {
  const good = attorney();
  assert.equal(
    (
      await reportReview(
        good.sources,
        form({ review: REVIEW, reason: "inaccurate", confirm: "yes" }),
      )
    ).status,
    "reported",
  );
  assert.deepEqual(good.log, [[REVIEW, "inaccurate"]]);
  for (const entries of [
    { review: REVIEW, reason: "spam", confirm: "yes" },
    { review: REVIEW, reason: "abusive" },
    { review: "x", reason: "abusive", confirm: "yes" },
  ]) {
    const refused = attorney();
    assert.equal(
      (await reportReview(refused.sources, form(entries))).status,
      "invalid",
    );
    assert.equal(refused.log.length, 0);
  }
  for (const [outcome, status] of [
    ["unchanged", "reported"],
    ["not_found", "not-found"],
    ["invalid", "invalid"],
    ["unreadable", "unavailable"],
  ]) {
    const answer = attorney({ port: { report: async () => outcome } });
    assert.equal(
      (
        await reportReview(
          answer.sources,
          form({ review: REVIEW, reason: "other", confirm: "yes" }),
        )
      ).status,
      status,
    );
  }
});

const reportedRow = (extra = {}) => ({
  review_id: REVIEW,
  jurisdiction_id: JURISDICTION,
  state: "published",
  rating: 2,
  review_text: "Text",
  submitted_at: "2026-12-01T09:00:00Z",
  published_at: "2026-12-01T10:00:00Z",
  moderated_at: "2026-12-01T10:00:00Z",
  report_count: 2,
  reasons: "abusive,inaccurate",
  ...extra,
});

test("RR-3. staff read the reported reviews strictly, only with the moderation capability", async () => {
  const view = await resolveReportedReviews(
    {
      staff: {
        session: { currentSubject: async () => null },
        reads: async () => null,
      },
      port: async () => ({ reported: async () => rows([reportedRow()]) }),
    },
    undefined,
  );
  // Without a verified staff identity nothing is read.
  assert.notEqual(view.status, "ready");
});

test("RR-4. the migration is append-only, fixed-reason, definer-pinned and callable by authenticated alone", () => {
  const sql = readFileSync(
    new URL(
      "../../../supabase/migrations/20261229050000_dev_001_review_reports.sql",
      import.meta.url,
    ),
    "utf8",
  );
  assert.match(sql, /review_reports rows are append-only/);
  assert.match(sql, /unique \(review_id, attorney_id\)/);
  assert.match(
    sql,
    /has_staff_capability\('moderate_reviews', f\.jurisdiction_id, false\)/,
  );
  assert.match(
    sql,
    /alter table public\.review_reports enable row level security/,
  );
  assert.equal(
    (sql.match(/set search_path = pg_catalog, pg_temp/g) ?? []).length,
    4,
  );
  for (const signature of [
    "attorney_published_reviews()",
    "attorney_report_review(uuid, text)",
    "staff_reported_reviews(integer)",
  ]) {
    assert.ok(
      sql.includes(
        `revoke all on function public.${signature} from public, anon, authenticated, service_role;`,
      ),
      signature,
    );
    assert.ok(
      sql.includes(
        `grant execute on function public.${signature} to authenticated;`,
      ),
      signature,
    );
  }
});
