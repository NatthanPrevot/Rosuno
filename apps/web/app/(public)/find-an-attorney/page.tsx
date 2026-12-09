// Find an attorney: the public directory (MVP-001 S5; MBS sections 10 and
// 18.1; TA sections 28, 29 and 55), in the owner's UI/UX design (Browse:
// breadcrumbs, filter bar, results header, card grid).
//
// Rendered on the server for every request; the same list for every
// visitor, signed in or not. The only request values read are the four
// filter query values (jurisdiction, practice area, availability, page),
// which the discovery use case checks on the server. The list is the
// database's own derived answer, in its own neutral order (by name): nothing
// here ranks, recommends or reorders, and a directory render persists
// nothing. Only the allowlisted public fields are shown. Each listed
// attorney links to the public profile and to the selection page, where the
// client chooses. DEV-001 pass 6: both carry the page's own filters and page
// number (the filters the client saw, which the selection records), and the
// card's Talk now or Schedule travels separately as the request path. DEV-001 pass 5 (Feature 4): the page's listed attorneys'
// published profile photos come from one public photo read per page of
// results; an attorney without one (or a read that fails) shows initials.
//
// DEV-001 pass 6 (Browse.dc.html): the design's filter bar (availability
// segments and menus, including the jurisdiction's offered types, lengths
// and price presets when configured), the results header with removable
// filter chips, "Clear all" (the required jurisdiction stays) and the order
// named for what it is, the no-one-live state with how many can be
// scheduled instead, and each card's offers and next opening from one
// batched public read. Filters only narrow; there is no sort.

import type { Metadata } from "next";
import { connection } from "next/server";

import { resolvePublicPhotoPaths } from "../../../src/application/attorney-photo.ts";
import {
  directoryPathOf,
  discoveryQueryOf,
  NO_REFINEMENTS,
  PRICE_CEILINGS,
  profilePathFor,
  resolveDirectory,
  type DirectoryContext,
} from "../../../src/application/discovery.ts";
import { getShellView } from "../../../src/application/shell.ts";
import { DISCOVERY_SOURCES } from "../../../src/infrastructure/discovery/discovery-adapter.ts";
import { SUPABASE_SERVER_SESSION_SOURCE } from "../../../src/infrastructure/identity/server-session-source.ts";
import { logRequestEvent } from "../../../src/infrastructure/observability/request-log.ts";
import { ATTORNEY_PHOTO_SOURCES } from "../../../src/infrastructure/professional/attorney-photo-adapter.ts";
import { AttorneyCard } from "../../../src/presentation/attorney-card.tsx";
import { Alert, AppLink } from "../../../src/presentation/design-system.tsx";
import { DirectoryFilters } from "../../../src/presentation/directory-filters.tsx";
import {
  CHOOSE_PROMPT,
  DIRECTORY_NOTE,
  INVALID_PROMPT,
  NO_JURISDICTIONS,
  ORDER_LABEL,
} from "../../../src/presentation/discovery-labels.ts";
import {
  modalityText,
  moneyText,
} from "../../../src/presentation/request-labels.ts";
import { SitePage } from "../../../src/presentation/site-chrome.tsx";
import { bookmarksFor } from "../../saved-bookmarks.tsx";
import { signOut } from "../../sign-in/actions.ts";
import { siteSessionFor } from "../../site-session.ts";
import { LiveRefresh } from "../../../src/presentation/live-refresh.tsx";
import { PRESENCE_REFRESH_SECONDS } from "../../../src/presentation/timing.ts";

export const metadata: Metadata = {
  title: "Find an attorney",
};

type QueryValue = string | string[] | undefined;

function CloseIcon() {
  return (
    <svg
      width="11"
      height="11"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.4"
      strokeLinecap="round"
      aria-hidden="true"
    >
      <path d="M6 6l12 12M18 6 6 18" />
    </svg>
  );
}

// DEV-001 pass 6: one removable filter of the results header, as the
// address of the same list without it (first page).
type Chip = { readonly label: string; readonly href: string };

function chipsOf(
  context: DirectoryContext,
  areaName: string | null,
  currency: string | null,
): readonly Chip[] {
  const without = (change: Partial<DirectoryContext>) =>
    directoryPathOf({ ...context, ...change, page: 1 });
  const { refinements } = context;
  const chips: Chip[] = [];
  if (context.availability !== "any") {
    chips.push({
      label:
        context.availability === "instant"
          ? "Available now"
          : "Schedule a time",
      href: without({ availability: "any" }),
    });
  }
  if (areaName !== null) {
    chips.push({ label: areaName, href: without({ practiceAreaId: null }) });
  }
  if (refinements.modality !== null) {
    chips.push({
      label: modalityText(refinements.modality),
      href: without({ refinements: { ...refinements, modality: null } }),
    });
  }
  if (refinements.durationMinutes !== null) {
    chips.push({
      label: `${refinements.durationMinutes} min`,
      href: without({
        refinements: { ...refinements, durationMinutes: null },
      }),
    });
  }
  if (refinements.maxPriceMinor !== null && currency !== null) {
    chips.push({
      label: `Up to ${moneyText(refinements.maxPriceMinor, currency)}`,
      href: without({ refinements: { ...refinements, maxPriceMinor: null } }),
    });
  }
  return chips;
}

function Breadcrumbs() {
  return (
    <nav className="crumbs" aria-label="Breadcrumb">
      <AppLink href="/">Home</AppLink>
      <span aria-hidden="true">/</span>
      <span className="l-cink" aria-current="page">
        Find an attorney
      </span>
    </nav>
  );
}

// DEV-001 visual reconciliation: the design's compass before "Help me find
// an attorney" (Browse.dc.html header).
function CompassIcon() {
  return (
    <svg
      width="15"
      height="15"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <circle cx="12" cy="12" r="9" />
      <path d="m15.5 8.5-2.2 4.8-4.8 2.2 2.2-4.8z" />
    </svg>
  );
}

function Heading() {
  return (
    <div className="row between l-mt14-aiflex-end-g32">
      <div className="stack l-g8">
        <h1
          className="h2 l-fs40"
          data-rz="directory.title"
          id="directory-title"
        >
          Find an attorney
        </h1>
        <p className="sm muted">{DIRECTORY_NOTE}</p>
      </div>
      <AppLink className="link sm" href="/find-an-attorney/help">
        <CompassIcon />
        Help me find an attorney
      </AppLink>
    </div>
  );
}

export default async function FindAnAttorneyPage({
  searchParams,
}: {
  readonly searchParams: Promise<{
    readonly jurisdiction?: QueryValue;
    readonly practice_area?: QueryValue;
    readonly availability?: QueryValue;
    readonly page?: QueryValue;
    // DEV-001 pass 6: the offer refinements.
    readonly modality?: QueryValue;
    readonly duration?: QueryValue;
    readonly max_price?: QueryValue;
  }>;
}) {
  // Derived on every request on the server; never prerendered or cached.
  await connection();
  // DEV-001 pass 10 (PASS3 C-DISC-2): the only listed jurisdiction is chosen
  // when none is asked for (as the home page does); the page then uses the
  // query the directory answered.
  const asked = discoveryQueryOf(await searchParams);
  const view = await resolveDirectory(DISCOVERY_SOURCES, asked, {
    chooseOnlyJurisdiction: true,
  });
  const query = view.status === "ready" ? view.query : asked;
  const shell = await getShellView(SUPABASE_SERVER_SESSION_SOURCE);
  // DEV-001 pass 15c: a staff member's header offers the staff workspace.
  const session = await siteSessionFor(shell);
  if (view.status !== "ready") {
    await logRequestEvent("warn", "discovery.view_unavailable", {
      route: "/find-an-attorney",
      outcome: view.status,
    });
    return (
      <SitePage session={session} signOut={signOut}>
        <section className="wrap pg l-pt28 rz-section-end">
          <Breadcrumbs />
          <Heading />
          <div className="l-mt24">
            <Alert tone="error" title="Something went wrong" role="alert">
              The directory could not be shown right now. Please try again
              later.
            </Alert>
          </div>
        </section>
      </SitePage>
    );
  }
  const results = view.results;
  const bookmarks = await bookmarksFor(shell);
  const jurisdiction =
    view.jurisdictions.find((option) => option.id === query.jurisdictionId) ??
    null;
  const area =
    view.practiceAreas.find((option) => option.id === query.practiceAreaId) ??
    null;
  const photos = await resolvePublicPhotoPaths(
    ATTORNEY_PHOTO_SOURCES,
    results?.entries.map((entry) => entry.attorneyId) ?? [],
  );
  // DEV-001 pass 6: the list's own context (its filters and page), for the
  // chips, the pager and the cards' links.
  const context: DirectoryContext | null =
    jurisdiction === null
      ? null
      : {
          jurisdictionId: jurisdiction.id,
          practiceAreaId: query.practiceAreaId,
          availability: query.availability,
          page: results?.page ?? 1,
          refinements: query.refinements ?? NO_REFINEMENTS,
        };
  const chips =
    context === null
      ? []
      : chipsOf(context, area?.name ?? null, view.options?.currency ?? null);
  return (
    <SitePage session={session} signOut={signOut}>
      {/* DEV-001 release 6 (pass 18b): "Available now" follows the server
          while the list is open (one fresh server render every 30 seconds
          while the tab is visible; presence itself is the database's). */}
      <LiveRefresh seconds={PRESENCE_REFRESH_SECONDS} />
      <section className="wrap pg l-pt28 rz-section-end">
        <Breadcrumbs />
        <Heading />
        {view.jurisdictions.length === 0 ? (
          // DEV-001 visual reconciliation: the design's empty-state panel.
          <div className="panel stack l-mt18-p48-aicenter-tacenter">
            <p className="h3 l-fs22-mt16">{NO_JURISDICTIONS}</p>
            <div className="row l-g8-mt20">
              <AppLink className="btn btn-line" href="/find-an-attorney/help">
                Help me find an attorney
              </AppLink>
            </div>
          </div>
        ) : (
          <DirectoryFilters
            jurisdictions={view.jurisdictions.map((option) => ({
              value: option.id,
              label: option.name,
            }))}
            practiceAreas={view.practiceAreas.map((option) => ({
              value: option.id,
              label: option.name,
            }))}
            options={
              view.options === null
                ? null
                : {
                    currency: view.options.currency,
                    modalities: view.options.modalities,
                    durations: view.options.durations,
                    priceCeilings: PRICE_CEILINGS[view.options.currency] ?? [],
                  }
            }
            selected={{
              jurisdiction: query.jurisdictionId,
              practiceArea: query.practiceAreaId,
              availability: query.availability,
              modality: query.refinements.modality,
              duration: query.refinements.durationMinutes,
              maxPrice: query.refinements.maxPriceMinor,
            }}
          />
        )}
        {view.prompt === "choose" && view.jurisdictions.length > 0 ? (
          <div className="panel stack l-mt18-p48-aicenter-tacenter">
            <p className="h3 l-fs22-mt16">Choose a state</p>
            <p className="body l-mt6-mw520">{CHOOSE_PROMPT}</p>
          </div>
        ) : null}
        {view.prompt === "invalid" ? (
          <div className="l-mt22-g24">
            <Alert tone="warning" title="Check the filters">
              {INVALID_PROMPT}
            </Alert>
          </div>
        ) : null}
        {results === null ||
        jurisdiction === null ||
        context === null ? null : (
          <>
            <div className="row between l-mt22-g24">
              <div className="row l-g10-fwrwrap">
                <span className="sm l-fw600">
                  {results.previousPage === null && results.nextPage === null
                    ? results.entries.length === 1
                      ? "1 attorney"
                      : `${results.entries.length} attorneys`
                    : `Attorneys ${(results.page - 1) * 20 + 1}–${(results.page - 1) * 20 + results.entries.length}`}
                </span>
                <span className="tok l-h28-fs12_5">
                  <span>Licensed in {jurisdiction.name}</span>
                </span>
                {chips.map((chip) => (
                  <AppLink
                    className="tok l-h28-fs12_5"
                    key={chip.href}
                    href={chip.href}
                    aria-label={`Remove ${chip.label}`}
                  >
                    <span>{chip.label}</span>
                    <span className="x" aria-hidden="true">
                      <CloseIcon />
                    </span>
                  </AppLink>
                ))}
                {chips.length === 0 ? null : (
                  <AppLink
                    className="link sm"
                    href={`/find-an-attorney?jurisdiction=${jurisdiction.id}`}
                  >
                    Clear all
                  </AppLink>
                )}
              </div>
              <span className="xs subtle">{ORDER_LABEL}</span>
            </div>
            {results.entries.length === 0 &&
            view.scheduledAlternative !== null &&
            view.scheduledAlternative.count > 0 ? (
              <div className="panel row l-mt18-p36-40-g40-jcspace-between">
                <div className="stack l-g6-mw640">
                  <p className="h3 l-fs22">
                    {area === null
                      ? "No one is available to talk right now"
                      : `No ${area.name} attorneys are available right now`}
                  </p>
                  <p className="body">
                    Attorneys turn on Talk Now when they’re ready to take
                    requests.{" "}
                    {`${view.scheduledAlternative.count}${view.scheduledAlternative.more ? "+" : ""} ${view.scheduledAlternative.count === 1 && !view.scheduledAlternative.more ? "attorney" : "attorneys"}`}{" "}
                    can be scheduled at an open time instead.
                  </p>
                </div>
                <div className="row l-g8">
                  <AppLink
                    className="btn btn-ink"
                    href={directoryPathOf({
                      ...context,
                      availability: "scheduled",
                      page: 1,
                    })}
                  >
                    Show open times
                  </AppLink>
                  <AppLink
                    className="btn btn-line"
                    href="/find-an-attorney/help"
                  >
                    Help me find an attorney
                  </AppLink>
                </div>
              </div>
            ) : results.entries.length === 0 ? (
              <div className="panel stack l-mt18-p48-aicenter-tacenter">
                <span
                  className="l-w48-h48-r14-dgrid-picenter-bgpaper"
                  aria-hidden="true"
                >
                  <svg
                    width="20"
                    height="20"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.8"
                    strokeLinecap="round"
                  >
                    <circle cx="11" cy="11" r="7" />
                    <path d="m20 20-3.5-3.5M8 11h6" />
                  </svg>
                </span>
                <p className="h3 l-fs22-mt16">
                  No attorneys match these filters
                </p>
                <p className="body l-mt6-mw520">
                  Try removing a filter or two. You can also tell us a little
                  more and we’ll narrow things down with you.
                </p>
                <div className="row l-g8-mt20">
                  <AppLink
                    className="btn btn-ink"
                    href={`/find-an-attorney?jurisdiction=${jurisdiction.id}`}
                  >
                    Clear filters
                  </AppLink>
                  <AppLink
                    className="btn btn-line"
                    href="/find-an-attorney/help"
                  >
                    Help me find an attorney
                  </AppLink>
                </div>
              </div>
            ) : (
              <div className="grid3 l-mt18">
                {results.entries.map((entry) => {
                  // DEV-001 pass 6: the filters and page the client saw.
                  const seen = {
                    attorneyId: entry.attorneyId,
                    jurisdictionId: jurisdiction.id,
                    practiceAreaId: query.practiceAreaId,
                    availability: query.availability,
                    page: results.page,
                    refinements: query.refinements,
                  };
                  return (
                    <AttorneyCard
                      key={entry.attorneyId}
                      entry={entry}
                      jurisdictionName={jurisdiction.name}
                      photoUrl={photos.get(entry.attorneyId) ?? null}
                      details={view.details.get(entry.attorneyId) ?? null}
                      filteredArea={area?.name ?? null}
                      profileHref={profilePathFor(entry.attorneyId, seen)}
                      lengths={view.options?.durations ?? null}
                      rating={view.ratings.get(entry.attorneyId) ?? null}
                      bookmark={bookmarks(
                        "card",
                        entry.attorneyId,
                        jurisdiction.id,
                        entry.displayName,
                        directoryPathOf({
                          jurisdictionId: jurisdiction.id,
                          practiceAreaId: query.practiceAreaId,
                          availability: query.availability,
                          page: results.page,
                          refinements: query.refinements,
                        }),
                      )}
                    />
                  );
                })}
              </div>
            )}
            {results.previousPage === null &&
            results.nextPage === null ? null : (
              <nav className="row l-mt22-g24 rz-pager" aria-label="Pages">
                {results.previousPage === null ? null : (
                  <AppLink
                    className="btn btn-line btn-sm"
                    href={directoryPathOf({
                      ...context,
                      page: results.previousPage,
                    })}
                  >
                    Previous page
                  </AppLink>
                )}
                {results.nextPage === null ? null : (
                  <AppLink
                    className="btn btn-line btn-sm"
                    href={directoryPathOf({
                      ...context,
                      page: results.nextPage,
                    })}
                  >
                    Next page
                  </AppLink>
                )}
              </nav>
            )}
          </>
        )}
      </section>
    </SitePage>
  );
}
