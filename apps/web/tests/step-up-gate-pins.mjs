// DEV-001 pass 7 (hosted E2E D2 residual): the one step-up gate call each
// attorney and staff page makes (not a test file; loaded by the route
// tests). A page names its own route, exactly its location under app/ (a
// dynamic segment in brackets), and a dynamic route also hands over its own
// route values (params); the gate checks the resulting path again before an
// account page is asked to return there (stepUpPathOf, stepUpTargetOf). The
// expected text is the formatter's own: one line when it fits in 80
// columns, otherwise one argument per line.

export function stepUpRouteOf(file) {
  if (!/^app\/(?:attorney|staff)(?:\/[^/]+)*\/page\.tsx$/.test(file)) {
    throw new Error(`not an attorney or staff page: ${file}`);
  }
  return `/${file.slice("app/".length, -"/page.tsx".length)}`;
}

export function stepUpGateOf(file) {
  const kind = file.startsWith("app/staff/") ? "staff" : "attorney";
  const route = stepUpRouteOf(file);
  const args = [
    `"${kind}"`,
    `"${route}"`,
    ...(route.includes("[") ? ["params"] : []),
  ];
  const flat = `  await requireSteppedUp(${args.join(", ")});`;
  return flat.length <= 80
    ? `${flat}\n`
    : `  await requireSteppedUp(\n${args.map((a) => `    ${a},\n`).join("")}  );\n`;
}

// The gate right after the prerendering opt-out.
export const stepUpPrefixOf = (file) =>
  `  await connection();\n${stepUpGateOf(file)}`;
