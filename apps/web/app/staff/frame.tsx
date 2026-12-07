// Shared frame of the staff configuration pages (MVP-001 S1).
//
// Presentation only, rendered on the server. The pages decide access through
// the staff configuration use cases; this module only frames what they
// decided. A refused request sees one fixed message and no configuration
// data; an unavailable one also writes one log line naming the route, with
// nothing the request carried.
//
// DEV-001: the owner's UI/UX design (UIUX-HANDOFF-P2 build_p8, Staff.dc.html):
// the page header and body inside the staff workspace frame the staff layout
// draws, the design's "not permitted" card for a refused request, and its
// links and pager. The layout's navigation is presentation only; every page
// keeps its own access decision.
//
// DEV-001 pass 11 (PASS3 N-S2, T0-3): a page whose times are shown in the
// viewer's zone says so with the viewer's zone ("Times in UTC" on the server
// and the browser's first render, as every LocalTime); a page whose exact UTC
// record is the point (the audit trail, break-glass access) keeps "Times in
// UTC".

import type { ReactNode } from "react";

import type { Pager } from "../../src/application/staff-configuration.ts";
import { routePathOf } from "../../src/application/session-assurance.ts";
import { protectedContinuationOf } from "../../src/application/sign-in-continuation.ts";
import { logRequestEvent } from "../../src/infrastructure/observability/request-log.ts";
import { Alert, AppLink } from "../../src/presentation/design-system.tsx";
import { LocalZoneLabel } from "../../src/presentation/local-time.tsx";
import {
  DenyCard,
  Lead,
  PagerRow,
  StaffBody,
  StaffHeader,
  TIMES_IN_UTC,
} from "../../src/presentation/staff-workspace.tsx";

export function StaffFrame({
  title,
  subtitle,
  lead,
  utc = false,
  local = false,
  children,
}: {
  // The destination's name for the page (the design's page header) and its
  // one-line subtitle.
  readonly title: string;
  readonly subtitle?: string;
  // Plain context under the header (the design's lead).
  readonly lead?: ReactNode;
  // The page shows server instants, always in UTC.
  readonly utc?: boolean;
  // DEV-001 pass 11: the page shows server instants in the viewer's zone.
  readonly local?: boolean;
  readonly children: ReactNode;
}) {
  return (
    <>
      <StaffHeader
        titleId="staff-configuration-title"
        title={title}
        subtitle={subtitle}
        aside={local ? <LocalZoneLabel /> : utc ? TIMES_IN_UTC : undefined}
      />
      {lead === undefined ? null : <Lead>{lead}</Lead>}
      <StaffBody>{children}</StaffBody>
    </>
  );
}

// A link back to the list a page belongs to, in the design's link style.
export function BackLink({
  href,
  children,
}: {
  readonly href: string;
  readonly children: ReactNode;
}) {
  return (
    <p className="st-backrow">
      <AppLink className="st-link st-back" href={href}>
        <svg
          width="14"
          height="14"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="m15 6-6 6 6 6" />
        </svg>
        {children}
      </AppLink>
    </p>
  );
}

// The address of one page of a list: the first page adds no page number. A
// base that already names a fixed query (MVP-001 S2: the job view's group)
// keeps it.
export function pageHref(base: string, page: number): string {
  return page === 1
    ? base
    : `${base}${base.includes("?") ? "&" : "?"}page=${page}`;
}

// Says which page this is and links to its neighbours, so no row of a list
// is ever left out without the page saying so.
export function PagerLinks({
  pager,
  base,
  noun,
  shown,
}: {
  readonly pager: Pager;
  readonly base: string;
  readonly noun: string;
  readonly shown: number;
}) {
  if (pager.previousPage === null && pager.nextPage === null) {
    return null;
  }
  const first = (pager.page - 1) * pager.pageSize + 1;
  return (
    <PagerRow
      note={
        <>
          {shown === 0
            ? `There are no ${noun} on page ${pager.page}.`
            : `Showing ${noun} ${first} to ${first + shown - 1}.`}
          {pager.nextPage === null
            ? ` There are no more ${noun}.`
            : ` More ${noun} are on the next page.`}
        </>
      }
      previous={
        pager.previousPage === null ? null : pageHref(base, pager.previousPage)
      }
      next={pager.nextPage === null ? null : pageHref(base, pager.nextPage)}
    />
  );
}

// Says that a list read within its bound reached it, so not every row is
// shown.
export function BoundNotice({
  complete,
  noun,
}: {
  readonly complete: boolean;
  readonly noun: string;
}) {
  return complete ? null : (
    <Alert tone="warning" title="Not every entry is shown" role="status">
      {`There are more ${noun} than this page can list. Only the first are shown; nothing is changed by that.`}
    </Alert>
  );
}

type Refused = {
  readonly status: "sign-in-required" | "denied" | "unavailable";
};

// The fixed page for a refused request. An unavailable page writes one log
// line naming the route and the outcome. DEV-001 (hosted E2E D2): the
// sign-in link returns to the page's own route when it is a plain protected
// path. DEV-001 hosted E2E r116 R12: a record page hands over its own route
// values too, so the link returns to the record itself: the route rebuilt
// from the checked values (routePathOf: one plain segment each), then the
// protected-continuation allow-list; anything else returns to the staff
// home.
export async function refusalPage(
  view: Refused,
  route: string,
  surface: string,
  routeValues?: Promise<Readonly<Record<string, string>>>,
): Promise<ReactNode> {
  if (view.status === "sign-in-required") {
    const continuation =
      protectedContinuationOf(routePathOf(route, await routeValues)) ??
      "/staff";
    return (
      <StaffFrame title="Sign in to continue">
        <DenyCard
          pill="Signed out"
          tone="neutral"
          role="status"
          links={
            <AppLink
              className="btn btn-ink btn-sm"
              href={`/sign-in?continuation=${encodeURIComponent(continuation)}`}
            >
              Sign in
            </AppLink>
          }
        >
          {`${surface} is available only to signed-in staff with the required capability.`}
        </DenyCard>
      </StaffFrame>
    );
  }
  if (view.status === "denied") {
    return (
      <StaffFrame title={`${surface} not available`}>
        <DenyCard
          pill="No access"
          tone="warning"
          role="status"
          links={
            <AppLink className="btn btn-line btn-sm" href="/staff">
              Go to Dashboard
            </AppLink>
          }
        >
          {/* DEV-001 release 4 (pass 15a): the design's "Not available yet"
              words. */}
          <span className="st-nav2">Not available yet</span>
          {` — you don't have permission to open ${surface.toLowerCase()}. This account does not hold a current capability for it; a staff profile alone grants none.`}
        </DenyCard>
      </StaffFrame>
    );
  }
  await logRequestEvent("warn", "staff_configuration.view_unavailable", {
    route,
    outcome: "unavailable",
  });
  return (
    <StaffFrame title={`${surface} unavailable`}>
      <DenyCard pill="Could not be opened" tone="error" role="alert">
        This could not be opened right now. Please try again later.
      </DenyCard>
    </StaffFrame>
  );
}
