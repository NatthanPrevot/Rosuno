// Home (the owner's UI/UX design: hero search, available now, two ways to
// consult, how it works, browse by legal issue, attorney invitation).
//
// Rendered on the server for every request. Session state is read only
// through the trusted server session source; the lists are the database's
// own public directory answer for the visitor's chosen jurisdiction, in its
// own neutral order. Nothing here ranks, recommends or stores anything.
// Policy answers (FAQ), status claims and legal statements are not rendered
// until approved content exists (MVP-001 Packet rule 11).
//
// DEV-001 website and appearance studio: the published appearance (read once
// per request through the application layer, validated against the
// presentation registry) may replace the registry's non-regulated text slots
// and order or hide the hideable sections; with nothing published, every
// slot renders the design's own text and the sections keep the design's
// order. The hero comes first and the available-now and legal-issue sections
// are always rendered, whatever a stored configuration says. Process and
// legal statements, status names, the neutral-order statement and the search
// form are never slots. In the studio's preview mode (rz-preview=1) the
// page renders the editor's saved draft instead, only for a holder of
// manage_site_appearance (decided by the use case and the database).
//
// DEV-001 visual reconciliation: the design's illustrative imagery is back
// (the hero image as the figure's default background, the two ways'
// consultation and example-calendar illustrations, the four step pictures),
// self-hosted and drawn by the illustrations module; none represents a
// listed attorney or carries a name, rating, review count or price. The
// trust row returns with the attorney status statement as the design's
// placeholder (a status claim is not ours to make).
//
// DEV-001 pass 6: the available-now cards show each listed attorney's
// published profile photo from one public photo read (initials otherwise),
// as the directory does. The design's interactions: a legal-issue filter on
// the available-now list (a GET form back here; the server reads the
// directory's instant list for that area and never broadens an unknown
// one), the carousel's count and arrows, the legal-issue explorer's tabs and
// panel, and the schedule links to the directory's scheduled filter.
//
// DEV-001 release 4 (pass 15c): a client lands here after signing in or
// confirming registration (without a booking continuation), and a staff
// member's header offers the staff workspace (siteSessionFor).

import type { Metadata } from "next";
import { connection } from "next/server";
import type { ReactNode } from "react";

import { resolvePageAppearance } from "../../src/application/appearance.ts";
import { websiteData } from "../../src/application/structured-data.ts";
import { structuredDataContext } from "../../src/infrastructure/environment/structured-data-context.ts";
import { StructuredData } from "../../src/presentation/structured-data.tsx";
import { resolvePublicPhotoPaths } from "../../src/application/attorney-photo.ts";
import {
  sectionOrderOf,
  type ValidAppearance,
} from "../../src/application/appearance-schema.ts";
import {
  discoveryQueryOf,
  NO_REFINEMENTS,
  profilePathFor,
  resolveAreaPresentations,
  resolveDirectory,
  type AreaPresentation,
  type DirectoryView,
  type FilterOption,
} from "../../src/application/discovery.ts";
import { getShellView } from "../../src/application/shell.ts";
import { APPEARANCE_SOURCES } from "../../src/infrastructure/appearance/appearance-adapter.ts";
import { DISCOVERY_SOURCES } from "../../src/infrastructure/discovery/discovery-adapter.ts";
import { SUPABASE_SERVER_SESSION_SOURCE } from "../../src/infrastructure/identity/server-session-source.ts";
import { ATTORNEY_PHOTO_SOURCES } from "../../src/infrastructure/professional/attorney-photo-adapter.ts";
import { AppLink } from "../../src/presentation/app-link.tsx";
import {
  HOME_SECTIONS,
  validateWithRegistry,
} from "../../src/presentation/appearance/registry.ts";
import { SlotText } from "../../src/presentation/appearance/slot.tsx";
import { AttorneyCard } from "../../src/presentation/attorney-card.tsx";
import {
  HomeAreaFilter,
  HomeCarousel,
} from "../../src/presentation/home-available.tsx";
import {
  LegalIssueExplorer,
  type LegalIssue,
} from "../../src/presentation/home-issues.tsx";
import {
  exampleCalendar,
  HeroImageDescription,
  ScheduleIllustration,
  StepIllustration,
  TalkNowIllustration,
  type StepNumber,
} from "../../src/presentation/illustrations.tsx";
import { HomeQuestions } from "../../src/presentation/public-pages.tsx";
import { SitePage } from "../../src/presentation/site-chrome.tsx";
import { HomeFinder } from "../home-finder.tsx";
import { signOut } from "../sign-in/actions.ts";
import { siteSessionFor } from "../site-session.ts";

export const metadata: Metadata = {
  title: "Rosuno",
};

type QueryValue = string | string[] | undefined;
type Appearance = ValidAppearance | null;

const STEPS: readonly {
  readonly step: StepNumber;
  readonly title: string;
  readonly detail: string;
}[] = Object.freeze([
  {
    step: 1,
    title: "Describe your issue",
    detail: "A few words is enough — or pick a legal issue.",
  },
  {
    step: 2,
    title: "Choose an attorney",
    detail: "Compare practice areas, prices and availability.",
  },
  {
    step: 3,
    title: "Request a consultation",
    detail: "It’s confirmed only once the attorney accepts.",
  },
  {
    step: 4,
    title: "Meet by video or audio",
    detail: "Right in your browser — nothing to install.",
  },
]);

function ArrowIcon() {
  return (
    <svg
      className="go"
      width="15"
      height="15"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M5 12h14M13 6l6 6-6 6" />
    </svg>
  );
}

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

// The directory for a jurisdiction (when known) and a practice area (when
// chosen); DEV-001 pass 6: an area without a jurisdiction is kept, and the
// directory then asks for the state.
function directoryHref(
  jurisdictionId: string | null,
  practiceAreaId: string | null,
): string {
  const query = [
    ...(jurisdictionId === null ? [] : [`jurisdiction=${jurisdictionId}`]),
    ...(practiceAreaId === null ? [] : [`practice_area=${practiceAreaId}`]),
  ];
  return query.length === 0
    ? "/find-an-attorney"
    : `/find-an-attorney?${query.join("&")}`;
}

// The visitor's jurisdiction, or the only listed one, and (DEV-001 pass 6)
// the legal issue the available-now filter chose: the directory's own
// instant list for exactly that area. A malformed or unknown area is the
// directory's "invalid" answer, never a broader list.
async function homeDirectory(
  jurisdiction: QueryValue,
  practiceArea: QueryValue,
): Promise<DirectoryView> {
  const first = await resolveDirectory(
    DISCOVERY_SOURCES,
    discoveryQueryOf({
      jurisdiction,
      practice_area: practiceArea,
      availability: "instant",
    }),
  );
  if (
    first.status === "ready" &&
    first.query.jurisdictionId === null &&
    first.jurisdictions.length === 1
  ) {
    return resolveDirectory(
      DISCOVERY_SOURCES,
      discoveryQueryOf({
        jurisdiction: first.jurisdictions[0].id,
        practice_area: practiceArea,
        availability: "instant",
      }),
    );
  }
  return first;
}

// The directory's scheduled list for the home's jurisdiction and area.
function openTimesHref(
  jurisdictionId: string | null,
  practiceAreaId: string | null,
): string {
  return `/find-an-attorney?${[
    ...(jurisdictionId === null ? [] : [`jurisdiction=${jurisdictionId}`]),
    ...(practiceAreaId === null ? [] : [`practice_area=${practiceAreaId}`]),
    "availability=scheduled",
  ].join("&")}`;
}

function AvailableNow({
  directory,
  appearance,
  photos,
}: {
  readonly directory: DirectoryView;
  readonly appearance: Appearance;
  // DEV-001 pass 6: the listed attorneys' published photo addresses.
  readonly photos: ReadonlyMap<string, string>;
}) {
  const ready = directory.status === "ready" ? directory : null;
  const jurisdictionId = ready?.query.jurisdictionId ?? null;
  const jurisdiction =
    ready?.jurisdictions.find((option) => option.id === jurisdictionId) ?? null;
  const results = ready?.results ?? null;
  const entries = results?.entries ?? [];
  // DEV-001 pass 6: the legal issue the filter chose (only a listed one).
  const area =
    ready?.practiceAreas.find(
      (option) => option.id === ready.query.practiceAreaId,
    ) ?? null;
  const filter =
    ready !== null && ready.practiceAreas.length > 0 ? (
      <HomeAreaFilter
        areas={ready.practiceAreas.map((option) => ({
          id: option.id,
          name: option.name,
        }))}
        jurisdictionId={jurisdictionId}
        selected={area?.id ?? null}
      />
    ) : null;
  const more = entries.length > 0 && results?.nextPage !== null;
  const shown = jurisdiction !== null && entries.length > 0;
  return (
    <section
      className="l-posrelative-z1-mt72-p96-0-88-bgpaper"
      data-rz="home.available"
      data-rz-section="home.available"
      id="available"
    >
      <div className="wrap">
        <div className="row between l-aiflex-end-g48">
          <div className="stack l-mw620">
            <span className="kicker l-clive-ink">
              <span className="dot" />
              Available now
            </span>
            <h2 className="h2 l-mt14" data-rz="home.available.title">
              Talk to an attorney right now
            </h2>
            <p className="body l-mt12">
              These attorneys can take a consultation request at this moment.
              You’ll see the full price before you send anything.
            </p>
          </div>
          <AppLink
            className="link sm l-mb4"
            data-rz="home.available.browse"
            data-rz-slot="home.available.browse"
            href={directoryHref(jurisdictionId, null)}
          >
            <SlotText appearance={appearance} id="home.available.browse" />
            <ArrowIcon />
          </AppLink>
        </div>
        {ready !== null && ready.jurisdictions.length > 1 ? (
          <nav className="row l-mt32-g24 rz-chips" aria-label="State">
            {ready.jurisdictions.map((option) => (
              <AppLink
                className={
                  option.id === jurisdictionId ? "opt-chip on" : "opt-chip"
                }
                aria-current={option.id === jurisdictionId ? "true" : undefined}
                key={option.id}
                href={`/?jurisdiction=${option.id}#available`}
              >
                {option.name}
              </AppLink>
            ))}
          </nav>
        ) : null}
        {shown && jurisdiction !== null ? (
          <HomeCarousel count={entries.length} more={more} filter={filter}>
            {entries.map((entry, index) => {
              // DEV-001 pass 6: the list the client saw is the first page of
              // the "available now" filter for the chosen legal issue; the
              // card's choice travels as the request path.
              const seen = {
                attorneyId: entry.attorneyId,
                jurisdictionId: jurisdiction.id,
                practiceAreaId: area?.id ?? null,
                availability: "instant" as const,
                page: 1,
                refinements: NO_REFINEMENTS,
              };
              return (
                <div
                  className="rz-slide"
                  role="group"
                  aria-roledescription="slide"
                  aria-label={`${index + 1} of ${entries.length}`}
                  key={entry.attorneyId}
                >
                  {/* DEV-001 release 6 (pass 17b): the canonical card with
                      the page's card facts (lengths, prices, types, the
                      first bookable start and the rating), as Browse. */}
                  <AttorneyCard
                    entry={entry}
                    jurisdictionName={jurisdiction.name}
                    photoUrl={photos.get(entry.attorneyId) ?? null}
                    filteredArea={area?.name ?? null}
                    profileHref={profilePathFor(entry.attorneyId, seen)}
                    details={ready?.details.get(entry.attorneyId) ?? null}
                    lengths={ready?.options?.durations ?? null}
                    rating={ready?.ratings.get(entry.attorneyId) ?? null}
                  />
                </div>
              );
            })}
          </HomeCarousel>
        ) : null}
        {shown || filter === null || jurisdiction === null ? null : (
          <div className="row between l-mt32-g24">{filter}</div>
        )}
        {shown ? null : (
          <div className="panel row l-mt20-p36-40-g40-jcspace-between">
            <div className="stack l-g6-mw620">
              <p className="h3 l-fs22">
                {ready === null || ready.prompt === "invalid"
                  ? "Attorney listings aren’t available right now"
                  : ready.jurisdictions.length === 0
                    ? "No states are listed yet"
                    : jurisdiction === null
                      ? "Choose the state connected to your matter"
                      : area === null
                        ? "No one is available to talk right now"
                        : `No ${area.name} attorneys are available right now`}
              </p>
              <p className="body">
                Attorneys turn on Talk Now when they’re ready to take requests.
                You can schedule a consultation at an open time instead.
              </p>
            </div>
            <div className="row l-g8">
              <AppLink
                className="btn btn-ink"
                href={openTimesHref(jurisdictionId, area?.id ?? null)}
              >
                See open times
              </AppLink>
              <AppLink
                className="btn btn-line"
                data-rz="home.available.browse"
                data-rz-slot="home.available.browse"
                href={directoryHref(jurisdictionId, null)}
              >
                <SlotText appearance={appearance} id="home.available.browse" />
              </AppLink>
            </div>
          </div>
        )}
        <div className="row between l-mt22-g24">
          <span className="xs subtle">
            Listed in no particular order — not ranked or recommended.{" "}
            <span className="ph">
              [Order of presentation and any presentation record — pending
              legal/technical decision]
            </span>
          </span>
        </div>
      </div>
    </section>
  );
}

// DEV-001 visual reconciliation: each way ends with the design's
// illustration (a consultation in the browser; an example calendar for the
// current month), drawn by the illustrations module.
function TwoWays({
  appearance,
  now,
  jurisdictionId,
}: {
  readonly appearance: Appearance;
  readonly now: Date;
  // DEV-001 pass 6: the home's jurisdiction, for the open-times link.
  readonly jurisdictionId: string | null;
}) {
  return (
    <section
      className="l-p120-0"
      data-rz="home.ways"
      data-rz-section="home.ways"
      id="schedule"
    >
      <div className="wrap">
        <div className="stack l-aicenter-tacenter">
          <span
            className="kicker"
            data-rz="home.ways.kicker"
            data-rz-slot="home.ways.kicker"
          >
            <SlotText appearance={appearance} id="home.ways.kicker" />
          </span>
          <h2
            className="h2 l-mt14"
            data-rz="home.ways.title"
            data-rz-slot="home.ways.title"
          >
            <SlotText appearance={appearance} id="home.ways.title" />
          </h2>
        </div>
        <div className="l-dgrid-cols1fr-1fr-g20-mt48">
          <article
            className="well stack l-p36-36-0-ovhidden"
            data-rz="home.ways.card"
          >
            <span className="kicker l-clive-ink">
              <span className="dot" />
              Talk now
            </span>
            <h3
              className="h3 l-mt12"
              data-rz="home.ways.now.title"
              data-rz-slot="home.ways.now.title"
            >
              <SlotText appearance={appearance} id="home.ways.now.title" />
            </h3>
            <p className="body l-m8-0-14-mw460">
              Send a request to an attorney who’s available now. Once they
              accept, you meet right in your browser.
            </p>
            <a
              className="link sm l-mb26"
              data-rz="home.ways.now.link"
              data-rz-slot="home.ways.now.link"
              href="#available"
            >
              <SlotText appearance={appearance} id="home.ways.now.link" />
              <ArrowIcon />
            </a>
            <TalkNowIllustration />
          </article>
          <article
            className="well stack l-p36-36-0-ovhidden"
            data-rz="home.ways.card"
          >
            <span className="kicker">
              <svg
                width="15"
                height="15"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.9"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <rect x="3.5" y="5" width="17" height="15.5" rx="2.5" />
                <path d="M3.5 10h17M8 3v4M16 3v4" />
              </svg>
              Schedule
            </span>
            <h3
              className="h3 l-mt12"
              data-rz="home.ways.schedule.title"
              data-rz-slot="home.ways.schedule.title"
            >
              <SlotText appearance={appearance} id="home.ways.schedule.title" />
            </h3>
            <p className="body l-m8-0-14-mw460">
              Pick an open time on an attorney’s calendar. It’s held for you
              while they review your request.
            </p>
            <AppLink
              className="link sm l-mb26"
              data-rz="home.ways.schedule.link"
              data-rz-slot="home.ways.schedule.link"
              href={openTimesHref(jurisdictionId, null)}
            >
              <SlotText appearance={appearance} id="home.ways.schedule.link" />
              <ArrowIcon />
            </AppLink>
            <ScheduleIllustration calendar={exampleCalendar(now)} />
          </article>
        </div>
      </div>
    </section>
  );
}

function HowItWorks({ appearance }: { readonly appearance: Appearance }) {
  return (
    <section
      className="l-p112-0-104-bgpaper"
      data-rz="home.how"
      data-rz-section="home.how"
      id="how"
    >
      <div className="wrap">
        <div className="row between l-aiflex-end-g48">
          <div className="stack">
            <span
              className="kicker"
              data-rz="home.how.kicker"
              data-rz-slot="home.how.kicker"
            >
              <SlotText appearance={appearance} id="home.how.kicker" />
            </span>
            <h2
              className="h2 l-mt14"
              data-rz="home.how.title"
              data-rz-slot="home.how.title"
            >
              <SlotText appearance={appearance} id="home.how.title" />
            </h2>
          </div>
          <div className="stack l-aiflex-end-g10">
            <p className="body l-mw360-taright">
              Four simple steps. Nothing is confirmed until the attorney
              accepts.
            </p>
            <AppLink className="link sm" href="/how-it-works">
              More about how it works
              <ArrowIcon />
            </AppLink>
          </div>
        </div>
        <ol
          className="l-dgrid-colsrp4-mm0-1fr-g24-mt52"
          data-rz="home.how.steps"
        >
          {STEPS.map((step, index) => (
            <li className="stack" key={step.title}>
              <StepIllustration step={step.step} />
              <div className="row l-g12-mt24">
                <span className="num l-fnone-w28-h28-r50pc-dgrid-picenter-7eb0e7">
                  {index + 1}
                </span>
                <span
                  className={
                    index === STEPS.length - 1
                      ? "rz-step-line rz-step-line--last"
                      : "rz-step-line"
                  }
                />
              </div>
              <p className="h4 l-mt16">{step.title}</p>
              <p className="sm muted l-mt4-mw260">{step.detail}</p>
            </li>
          ))}
        </ol>
      </div>
    </section>
  );
}

// DEV-001 pass 6: the design's legal-issue explorer over the active
// catalogue areas (the public discovery read), each linking to the
// directory for that area. Area summaries and example situations are the
// owner's configuration; none is written here. DEV-001 pass 7: each area's
// summary and examples come from the public presentation read (the staff
// catalogue's "Home page text"); an area without copy shows none.
function BrowseByIssue({
  directory,
  appearance,
  presentations,
}: {
  readonly directory: DirectoryView;
  readonly appearance: Appearance;
  readonly presentations: ReadonlyMap<string, AreaPresentation>;
}) {
  const ready = directory.status === "ready" ? directory : null;
  const catalogue: readonly FilterOption[] = ready?.practiceAreas ?? [];
  const jurisdictionId = ready?.query.jurisdictionId ?? null;
  const areas: readonly LegalIssue[] = catalogue.map((area) => ({
    id: area.id,
    name: area.name,
    summary: presentations.get(area.id)?.summary ?? null,
    examples: presentations.get(area.id)?.examples ?? [],
    directoryHref: directoryHref(jurisdictionId, area.id),
  }));
  return (
    <section
      className="l-p120-0-104"
      data-rz="home.issues"
      data-rz-section="home.issues"
      id="legal-issues"
    >
      <div className="wrap">
        <div className="row between l-aiflex-end-g48">
          <div className="stack">
            <span
              className="kicker"
              data-rz="home.issues.kicker"
              data-rz-slot="home.issues.kicker"
            >
              <SlotText appearance={appearance} id="home.issues.kicker" />
            </span>
            <h2
              className="h2 l-mt14"
              data-rz="home.issues.title"
              data-rz-slot="home.issues.title"
            >
              <SlotText appearance={appearance} id="home.issues.title" />
            </h2>
          </div>
          <p
            className="body l-mw400-taright"
            data-rz="home.issues.lead"
            data-rz-slot="home.issues.lead"
          >
            <SlotText appearance={appearance} id="home.issues.lead" />
          </p>
        </div>
        {areas.length === 0 ? (
          <>
            <div className="panel stack l-p32-32-28 l-mt44 rz-issues-empty">
              <p className="h3">No legal issues are listed yet.</p>
              <AppLink className="link sm" href="/find-an-attorney/help">
                <CompassIcon />
                Help me find an attorney
              </AppLink>
            </div>
            <p className="xs subtle l-mt14">
              Examples only — choosing an area isn’t legal advice or a legal
              classification.
            </p>
          </>
        ) : (
          <LegalIssueExplorer areas={areas} />
        )}
      </div>
    </section>
  );
}

function AttorneyInvitation({
  appearance,
}: {
  readonly appearance: Appearance;
}) {
  return (
    <section
      className="l-p0-0-88"
      data-rz="home.attorneys"
      data-rz-section="home.attorneys"
      id="attorneys"
    >
      <div className="wrap">
        <div
          className="well row l-g20-p26-28-26-26"
          data-rz="home.attorneys.card"
        >
          <span
            className="l-w44-h44-r12-dgrid-picenter-fnone-b-811191"
            aria-hidden="true"
          >
            <svg
              width="19"
              height="19"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.7"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <rect x="3" y="7" width="18" height="13" rx="2.5" />
              <path d="M8 7V5a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2M3 12.5h18" />
            </svg>
          </span>
          <span className="stack l-f1-g2">
            <span
              className="h4 l-fs17"
              data-rz="home.attorneys.title"
              data-rz-slot="home.attorneys.title"
            >
              <SlotText appearance={appearance} id="home.attorneys.title" />
            </span>
            <span
              className="sm muted"
              data-rz="home.attorneys.body"
              data-rz-slot="home.attorneys.body"
            >
              <SlotText appearance={appearance} id="home.attorneys.body" />
            </span>
          </span>
          <AppLink
            className="link sm l-mr10"
            data-rz="home.attorneys.apply"
            data-rz-slot="home.attorneys.apply"
            href="/attorney/apply"
          >
            <SlotText appearance={appearance} id="home.attorneys.apply" />
          </AppLink>
          <AppLink
            className="btn btn-line"
            data-rz="home.attorneys.explore"
            data-rz-slot="home.attorneys.explore"
            href="/for-attorneys"
          >
            <SlotText appearance={appearance} id="home.attorneys.explore" />
            <ArrowIcon />
          </AppLink>
        </div>
      </div>
    </section>
  );
}

// DEV-001 visual reconciliation: the design's hero image is the figure's
// default background (product.css); a published (or, in preview mode, saved
// draft) studio background for the figure replaces it in the stylesheet,
// and then the designed image's description is no longer rendered.
function heroImageReplaced(appearance: Appearance): boolean {
  return appearance?.components?.["home.hero.figure"]?.background !== undefined;
}

function HomeHero({
  directory,
  appearance,
}: {
  readonly directory: DirectoryView;
  readonly appearance: Appearance;
}) {
  const ready = directory.status === "ready" ? directory : null;
  return (
    <section
      className="l-posrelative-z30-pt32"
      data-rz="home.hero"
      data-rz-section="home.hero"
    >
      <div className="wrap">
        <div className="l-dgrid-colsmm0-1fr-540-g72-aicenter">
          <div className="stack">
            <h1
              className="display"
              data-rz="home.hero.title"
              data-rz-slot="home.hero.title"
            >
              <SlotText appearance={appearance} id="home.hero.title" />
            </h1>
            <p
              className="lead l-mt22-mw520"
              data-rz="home.hero.lead"
              data-rz-slot="home.hero.lead"
            >
              <SlotText appearance={appearance} id="home.hero.lead" />
            </p>
            <HomeFinder
              practiceAreas={ready?.practiceAreas ?? []}
              jurisdictions={ready?.jurisdictions ?? []}
            />
          </div>
          <figure
            className="l-posrelative-h580-rcalcr-1_6-ovhidd-b518bf rz-hero-figure"
            data-rz="home.hero.figure"
          >
            {heroImageReplaced(appearance) ? null : <HeroImageDescription />}
            <span className="status l-l16-bo16-h32-p0-12-fs13-fw500-cink-2">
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
                <rect x="3" y="6" width="13" height="12" rx="2.5" />
                <path d="m16 10 5-3v10l-5-3" />
              </svg>
              Video or audio, right in your browser
            </span>
          </figure>
        </div>
        <ul className="trust l-mt56">
          <li>
            <span className="ti">
              <svg
                width="17"
                height="17"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.7"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M12 3v18M8 21h8M5 7h14M5 7l-2.5 6a3 3 0 0 0 5 0zM19 7l-2.5 6a3 3 0 0 0 5 0z" />
              </svg>
            </span>
            <span className="stack l-g2">
              <span className="sm l-fw600">
                <span className="ph">
                  [Attorney status statement — per policy]
                </span>
              </span>
              <span className="sm muted">
                Each sets their own prices and hours
              </span>
            </span>
          </li>
          <li>
            <span className="ti">
              <svg
                width="17"
                height="17"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.7"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <rect x="5" y="11" width="14" height="10" rx="2" />
                <path d="M8 11V8a4 4 0 0 1 8 0v3" />
              </svg>
            </span>
            <span className="stack l-g2">
              <span className="sm l-fw600">Private consultations</span>
              <span className="sm muted">Video or audio · never recorded</span>
            </span>
          </li>
          <li>
            <span className="ti">
              <svg
                width="17"
                height="17"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.7"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M3 12V4h8l10 10-8 8z" />
                <circle cx="7.5" cy="8.5" r="1.5" />
              </svg>
            </span>
            <span className="stack l-g2">
              <span className="sm l-fw600">Prices before you request</span>
              <span className="sm muted">
                Nothing is booked until the attorney accepts
              </span>
            </span>
          </li>
        </ul>
      </div>
    </section>
  );
}

export default async function HomePage({
  searchParams,
}: {
  readonly searchParams: Promise<{
    readonly jurisdiction?: QueryValue;
    // DEV-001 pass 6: the available-now filter's legal issue.
    readonly practice_area?: QueryValue;
    readonly "rz-preview"?: QueryValue;
  }>;
}) {
  // Session state belongs to each request on the server; never prerender it.
  await connection();
  const view = await getShellView(SUPABASE_SERVER_SESSION_SOURCE);
  const { jurisdiction, "rz-preview": previewValue } = await searchParams;
  // DEV-001 pass 6: the available-now filter's legal issue.
  const { practice_area: practiceArea } = await searchParams;
  const directory = await homeDirectory(jurisdiction, practiceArea);
  // DEV-001 pass 7: the practice areas' home page copy (none without it).
  const presentations = await resolveAreaPresentations(DISCOVERY_SOURCES);
  const photos = await resolvePublicPhotoPaths(
    ATTORNEY_PHOTO_SOURCES,
    directory.status === "ready"
      ? (directory.results?.entries.map((entry) => entry.attorneyId) ?? [])
      : [],
  );
  // The published appearance; in the studio's preview mode (exactly
  // rz-preview=1) a holder of manage_site_appearance sees the saved draft
  // (the use case decides; anyone else still sees the published version).
  const { configuration } = await resolvePageAppearance(
    APPEARANCE_SOURCES,
    validateWithRegistry,
    previewValue === "1",
  );
  const sections: Readonly<Record<string, ReactNode>> = {
    "home.hero": (
      <HomeHero
        key="home.hero"
        directory={directory}
        appearance={configuration}
      />
    ),
    "home.available": (
      <AvailableNow
        key="home.available"
        directory={directory}
        appearance={configuration}
        photos={photos}
      />
    ),
    "home.ways": (
      <TwoWays
        key="home.ways"
        appearance={configuration}
        now={new Date()}
        jurisdictionId={
          directory.status === "ready" ? directory.query.jurisdictionId : null
        }
      />
    ),
    "home.how": <HowItWorks key="home.how" appearance={configuration} />,
    "home.issues": (
      <BrowseByIssue
        key="home.issues"
        directory={directory}
        appearance={configuration}
        presentations={presentations}
      />
    ),
    "home.attorneys": (
      <AttorneyInvitation key="home.attorneys" appearance={configuration} />
    ),
  };
  // DEV-001 pass 15c: a staff member's header offers the staff workspace.
  return (
    <SitePage session={await siteSessionFor(view)} signOut={signOut}>
      {/* DEV-001: the platform and the site, as structured data (production
          only; nothing but the name and the address). */}
      <StructuredData data={websiteData(structuredDataContext())} />
      {sectionOrderOf(configuration, HOME_SECTIONS).map((id) => sections[id])}
      {/* DEV-001 release 6 (pass 17b2; decision register row 37): the
          reference's closing questions, a fixed section. */}
      <HomeQuestions />
    </SitePage>
  );
}
