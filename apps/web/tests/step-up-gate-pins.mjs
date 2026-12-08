// DEV-001 pass 7 (hosted E2E D2 residual): the one step-up gate call each
// attorney and staff page makes (not a test file; loaded by the route
// tests). A page names its own route, exactly its location under app/ (a
// dynamic segment in brackets), and a dynamic route also hands over its own
// route values (params); the gate checks the resulting path again before an
// account page is asked to return there (stepUpPathOf, stepUpTargetOf). The
// expected text is the formatter's own: one line when it fits in 80
// columns, otherwise one argument per line.
// DEV-001 release 6 staging fixes (L5): a page that reads its query
// (searchParams) also hands its query values to the gate, after its route
// values or null, so a step-up returns to the page with its query.

import { readFileSync } from "node:fs";

const appRoot = new URL("../", import.meta.url);

export function stepUpRouteOf(file) {
  if (!/^app\/(?:attorney|staff)(?:\/[^/]+)*\/page\.tsx$/.test(file)) {
    throw new Error(`not an attorney or staff page: ${file}`);
  }
  return `/${file.slice("app/".length, -"/page.tsx".length)}`;
}

export function stepUpGateOf(file) {
  const kind = file.startsWith("app/staff/") ? "staff" : "attorney";
  const route = stepUpRouteOf(file);
  const query = /\bsearchParams\b/.test(
    readFileSync(new URL(file, appRoot), "utf8"),
  );
  const args = [
    `"${kind}"`,
    `"${route}"`,
    ...(route.includes("[") ? ["params"] : query ? ["null"] : []),
    ...(query ? ["searchParams"] : []),
  ];
  const flat = `  await requireSteppedUp(${args.join(", ")});`;
  return flat.length <= 80
    ? `${flat}\n`
    : `  await requireSteppedUp(\n${args.map((a) => `    ${a},\n`).join("")}  );\n`;
}

// The gate right after the prerendering opt-out.
export const stepUpPrefixOf = (file) =>
  `  await connection();\n${stepUpGateOf(file)}`;
