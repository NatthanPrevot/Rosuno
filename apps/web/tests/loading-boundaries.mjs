// DEV-001 release 6 (pass 17a; the owner's directive: loading
// placeholders): the workspaces' loading boundaries, exactly these files.
// Each is the one template checked here: it imports only its area's
// placeholder from src/presentation/loading-skeleton.tsx and its one export
// is the default Loading drawing that placeholder (no data, no request
// input). No boundary sits above a page that can answer "not found" (the
// application-shell test 3 checks every page).
//
// The route inventories of the earlier tests list each area's own files;
// they leave out exactly these boundaries (withoutLoadingBoundaries), each
// checked against the template first, so nothing else can hide among them.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const appRoot = new URL("../", import.meta.url);

export const LOADING_BOUNDARIES = Object.freeze([
  "app/attorney/complaints/loading.tsx",
  "app/attorney/compliance/loading.tsx",
  "app/attorney/consultations/history/loading.tsx",
  "app/attorney/dashboard/loading.tsx",
  "app/attorney/documents/loading.tsx",
  "app/attorney/earnings/loading.tsx",
  "app/attorney/messages/loading.tsx",
  "app/attorney/notifications/loading.tsx",
  "app/attorney/offers/loading.tsx",
  "app/attorney/practice-areas/loading.tsx",
  "app/attorney/professional/loading.tsx",
  "app/attorney/reviews/loading.tsx",
  "app/attorney/schedule/loading.tsx",
  "app/client/complaints/loading.tsx",
  "app/client/documents/loading.tsx",
  "app/client/messages/loading.tsx",
  "app/client/notifications/loading.tsx",
  "app/client/payments/methods/loading.tsx",
  "app/client/privacy/loading.tsx",
  "app/client/reviews/loading.tsx",
  "app/client/saved/loading.tsx",
  "app/client/settings/loading.tsx",
  "app/staff/analytics/loading.tsx",
  "app/staff/appearance/loading.tsx",
  "app/staff/attorneys/loading.tsx",
  "app/staff/audit/loading.tsx",
  "app/staff/break-glass/loading.tsx",
  "app/staff/capabilities/loading.tsx",
  "app/staff/catalog/loading.tsx",
  "app/staff/clients/loading.tsx",
  "app/staff/compliance/loading.tsx",
  "app/staff/finance/exceptions/loading.tsx",
  "app/staff/finance/summary/loading.tsx",
  "app/staff/intake-configuration/loading.tsx",
  "app/staff/jobs/loading.tsx",
  "app/staff/jurisdiction-review/loading.tsx",
  "app/staff/jurisdictions/loading.tsx",
  "app/staff/launch/loading.tsx",
  "app/staff/legal-holds/loading.tsx",
  "app/staff/operations/loading.tsx",
  "app/staff/policies/loading.tsx",
  "app/staff/referrals/loading.tsx",
  "app/staff/reviews/loading.tsx",
  "app/staff/reviews/reported/loading.tsx",
  "app/staff/system-health/loading.tsx",
  "app/staff/verification/loading.tsx",
]);

const SKELETONS = Object.freeze({
  attorney: "AttorneyColumnSkeleton",
  client: "ClientColumnSkeleton",
  staff: "StaffPageSkeleton",
});

// The code of a boundary without its comments, checked against the one
// template for its area.
export function assertLoadingBoundary(file) {
  assert.ok(LOADING_BOUNDARIES.includes(file), file);
  const area = file.split("/")[1];
  const skeleton = SKELETONS[area];
  assert.ok(skeleton !== undefined, file);
  const depth = file.split("/").length - 1;
  const code = readFileSync(new URL(file, appRoot), "utf8")
    .replace(/^\s*\/\/.*$/gm, "")
    .trim();
  assert.equal(
    code,
    `import { ${skeleton} } from "${"../".repeat(depth)}src/presentation/loading-skeleton.tsx";\n\nexport default function Loading() {\n  return <${skeleton} />;\n}`,
    file,
  );
}

// The files of a route inventory without the loading boundaries, each of
// which must match the template.
export function withoutLoadingBoundaries(files) {
  return files.filter((file) => {
    if (!LOADING_BOUNDARIES.includes(file)) {
      return true;
    }
    assertLoadingBoundary(file);
    return false;
  });
}
