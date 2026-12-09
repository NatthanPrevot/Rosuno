// DEV-001: a returning client's saved card at booking.
//
// SC-1 the migration's function is internal to the payment worker (service_role
// alone) and answers only for a running checkout job and a client who holds an
// active saved card; SC-2 the hosted page is wired through that customer and
// nothing else about the payment changes; SC-3 the review names the saved
// cards and says the client chooses one and confirms on the payment page.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const read = (path) =>
  readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const migration = readFileSync(
  new URL(
    "../../../supabase/migrations/20261229020000_dev_001_booking_saved_card.sql",
    import.meta.url,
  ),
  "utf8",
);

test("SC-1. the customer lookup is for the payment worker alone and needs a running checkout job and an active saved card", () => {
  assert.match(
    migration,
    /revoke all on function public\.payment_checkout_customer\(uuid\) from public, anon, authenticated, service_role;/,
  );
  assert.match(
    migration,
    /grant execute on function public\.payment_checkout_customer\(uuid\) to service_role;/,
  );
  assert.doesNotMatch(migration, /to authenticated/);
  assert.match(migration, /j\.state = 'running'/);
  assert.match(migration, /j\.job_type = 'payment\.checkout'/);
  assert.match(migration, /m\.removed_at is null/);
  assert.match(migration, /security definer/);
  assert.match(migration, /set search_path = pg_catalog, pg_temp/);
});

test("SC-2. the hosted page names the customer and offers the saved cards; the lookup is read-only and retried when unknown", () => {
  const provider = read("src/infrastructure/payments/stripe-provider.ts");
  assert.match(provider, /customer: customerReference,/);
  assert.match(provider, /allow_redisplay_filters\]\[0\]/);
  // The page stays one hosted Checkout Session in payment mode with manual
  // capture: no PaymentIntent is created or confirmed by Rosuno.
  assert.match(provider, /mode: "payment"/);
  assert.match(provider, /"payment_intent_data\[capture_method\]": "manual"/);
  assert.doesNotMatch(provider, /\/v1\/payment_intents["'`]/);
  const jobs = read("src/application/payments.ts");
  assert.match(jobs, /if \(customer === "unknown"\) \{\n\s+return retry\(\);/);
});

test("SC-3. the review names the saved cards and says the client chooses and confirms on the payment page", () => {
  const note = read("app/client/requests/new/saved-methods-note.tsx");
  assert.match(note, /will be offered on the payment page/);
  assert.match(note, /confirm the payment/);
  assert.match(note, /you won’t enter card details again/);
  assert.match(read("app/client/requests/new/page.tsx"), /<SavedMethodsNote/);
});
