// Step-up gate for the attorney and staff routes (MVP-001 S2).
//
// Server-only. Every attorney page and staff page calls requireSteppedUp
// right after opting out of prerendering, before it reads anything else, and
// every attorney or staff server action asks stepUpRefusal before it hands
// anything to its use case. An attorney or staff principal whose session is
// not stepped up is sent to one fixed account page (the code confirmation,
// or the authenticator setup when there is none yet), and a change returns
// one fixed refusal without anything being sent. Anyone else passes through
// unchanged to the route's own access decision. Nothing the request carries
// is read here, and the only destinations are the fixed account pages.
//
// DEV-001 pass 7 (hosted E2E D2 residual): a page names its own route (its
// location under app/) and, for a dynamic route, hands over its own route
// values; the account page is then asked to return to exactly that page,
// once the application has checked the path (stepUpPathOf: a protected path
// inside the served workspace, or the fixed account page). The staff layout
// asks steppedUp, which sends nothing anywhere: the page's own gate sends
// the request on with its own path.
//
// DEV-001 release 6 (pass 17c1; DEC-20261201-MFA-ACTIVATION): an attorney
// account that has never enrolled a second factor passes at single-factor
// assurance on its own application, applicant workspace and account
// preparation pages only (the page's own route among SINGLE_FACTOR_ROUTES),
// and the server actions of those pages ask stepUpRefusal with the
// single-factor scope; every other attorney page and action is gated as
// before. The database decides the same rule again for every call.
//
// DEV-001 release 6 staging fixes (L5): a page that reads its query also
// hands over its own query values (searchParams), so the account page
// returns to the page with its query (stepUpQueryOf; the path is checked as
// before, and the query is only ever re-encoded into its canonical form).

import { redirect } from "next/navigation";
import { cache } from "react";

import {
  resolveStepUpGate,
  routePathOf,
  stepUpPathOf,
  stepUpQueryOf,
  stepUpRefusalOf,
  type PrincipalKind,
  type StepUpScope,
} from "../../src/application/session-assurance.ts";
import { STEP_UP_SOURCES } from "../../src/infrastructure/identity/authenticator-provider.ts";

// DEV-001 release 6 (pass 17a; server time per page): the gate's answer for
// one principal kind is read once per server render (React's cache is scoped
// to one request: the layout and the page of that request share the answer,
// and nothing outlives the request or crosses to another one). A Server
// Action is not a render, so every action still asks the gate afresh
// (stepUpRefusal).
const gateOfThisRender = cache((kind: PrincipalKind) =>
  resolveStepUpGate(STEP_UP_SOURCES, kind),
);

// For a page: returns only when the request may go on to the page's own
// access decision.
export async function requireSteppedUp(
  kind: PrincipalKind,
  route?: string,
  routeValues?: Promise<Readonly<Record<string, string>>> | null,
  // DEV-001 release 6 staging fixes (L5): the page's own query values.
  query?: Promise<unknown>,
): Promise<void> {
  const path = stepUpPathOf(
    await gateOfThisRender(kind),
    kind,
    returnPathOf(
      routePathOf(route, (await routeValues) ?? undefined),
      stepUpQueryOf(await query),
    ),
    route,
  );
  if (path !== null) {
    redirect(path);
  }
}

// DEV-001 pass 7: for a layout: whether the request's session passes the
// gate. It redirects nowhere.
// DEV-001 release 6 staging fixes (L5): the stopped page's path with its
// query (the path alone when the query does not fit the step-up rules). The
// route itself never carries a query or fragment (none is returned to);
// stepUpPathOf checks the result again before using it.
function returnPathOf(path: string | null, query: string | null) {
  return path === null || /[?#]/.test(path) ? null : `${path}${query ?? ""}`;
}

export async function steppedUp(kind: PrincipalKind): Promise<boolean> {
  return stepUpPathOf(await gateOfThisRender(kind), kind) === null;
}

// For a server action: the fixed refusal to return before anything is sent,
// or null when the change may go on to its use case. DEV-001 release 6: the
// single-factor pages' own actions name their scope.
export async function stepUpRefusal(kind: PrincipalKind, scope?: StepUpScope) {
  return stepUpRefusalOf(
    await resolveStepUpGate(STEP_UP_SOURCES, kind),
    scope ?? null,
  );
}

// DEV-001 release 6 (DEC-20261201-MFA-ACTIVATION): for an attorney page, the
// state of the account's two-step sign-in as this render's gate answered it:
// "on" (this session is verified with a second factor), "off" (the account
// has never enrolled one), or "unknown" (anything else).
export async function attorneyTwoStepState(): Promise<
  "on" | "off" | "unknown"
> {
  const gate = await gateOfThisRender("attorney");
  return gate.status === "pass"
    ? "on"
    : gate.status === "never-enrolled"
      ? "off"
      : "unknown";
}
