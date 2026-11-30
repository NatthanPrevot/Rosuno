// DEV-001 pass 11: the attorney Overview's "To finish" card (PASS3 A-PROF-1),
// the calendar laid out in the attorney's own zone (N-A3), fees per length
// with "What clients see" (A-PRICE-1/2), the schedule's split forms and
// "Times a client can pick" (A-AVL-1/2), staff times in the viewer's zone
// (N-S2), the staff consultation lists (S-CONS-1/2), the small items and the
// attorney's application history (A-APP-5). CSP holds throughout: no inline
// style and no raw markup.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import {
  isListed,
  notListedFactOf,
} from "../src/application/attorney-listing.ts";

const appRoot = new URL("../", import.meta.url);
const read = (path) => readFileSync(new URL(path, appRoot), "utf8");
const codeOf = (source) =>
  source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

const ID = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

test("P11-1. the Overview's 'To finish' card: after the activity counts, and only once they are read (an approved attorney), the attorney's own offers and listing are read, each deciding access again; the rows name each permitted length without a fee, no weekly hours and each jurisdiction not listed with the fact the attorney's own records give, never a guess", () => {
  const code = codeOf(read("app/attorney/dashboard/page.tsx"));
  const order = [
    "await resolveAttorneyDashboard(",
    "await resolveAttorneyActivity(",
    "resolveAttorneyOffers(OFFER_SOURCES),",
    "resolveOwnListings(ATTORNEY_PROFESSIONAL_SOURCES, DISCOVERY_SOURCES),",
  ].map((step) => code.indexOf(step));
  assert.ok(
    order.every((at, n) => at > 0 && (n === 0 || at > order[n - 1])),
    String(order),
  );
  assert.equal(code.match(/resolveAttorneyOffers\(/g).length, 1);
  assert.equal(code.match(/resolveOwnListings\(/g).length, 1);
  assert.ok(
    code
      .replace(/\s+/g, " ")
      .includes(
        'const [offers, listings] = activity.status === "ready" ? await Promise.all([',
      ),
  );
  assert.ok(
    code.includes('title={todos.length === 0 ? "Availability" : "To finish"}'),
  );
  assert.ok(code.includes('detail: "Clients can’t request this length yet",'));
  // The listing facts, from the attorney's own records only.
  const listing = (overrides = {}) => ({
    jurisdictionId: ID(1),
    jurisdiction: "Synthetic One (SY1)",
    waitlist: false,
    profile: { status: "not-found" },
    ...overrides,
  });
  assert.equal(isListed(listing()), false);
  assert.equal(
    isListed(listing({ profile: { status: "ready", offers: [] } })),
    true,
  );
  assert.equal(isListed(listing({ profile: null })), false);
  assert.deepEqual(notListedFactOf(listing({ waitlist: true }), []), {
    kind: "waitlist",
  });
  assert.deepEqual(notListedFactOf(listing(), []), {
    kind: "no-determination",
  });
  const entry = (result, context = "Jurisdiction") => ({
    jurisdiction: "Synthetic One (SY1)",
    context,
    result,
    evaluatedAt: "2026-11-20T10:00:00Z",
  });
  // A practice-area determination is not the jurisdiction's.
  assert.deepEqual(
    notListedFactOf(listing(), [entry("eligible", "Synthetic area")]),
    { kind: "no-determination" },
  );
  assert.deepEqual(notListedFactOf(listing(), [entry("not_eligible")]), {
    kind: "determination",
    result: "not_eligible",
    evaluatedAt: "2026-11-20T10:00:00Z",
  });
  assert.equal(notListedFactOf(listing(), [entry("eligible")]), null);
  // The helper reads only the two existing use cases.
  const helper = codeOf(read("src/application/attorney-listing.ts"));
  assert.equal(helper.match(/await resolveProfessionalSetup\(/g).length, 1);
  assert.equal(helper.match(/await resolveAttorneyProfile\(/g).length, 1);
  assert.doesNotMatch(helper, /\.rpc\(|\.from\(|createClient|service_role/);
});
