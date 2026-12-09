// The client's Saved attorneys (DEV-001; Client.dc.html "Saved attorneys",
// CX-06-Saved). The attorneys the client bookmarked to compare, newest first,
// each as the directory's own card in its jurisdiction with the bookmark
// pressed; an empty state offers the directory. An attorney who is no longer
// listed is not drawn (the record is kept and returns with the listing).
//
// Access belongs to each request on the server: a visitor is asked to sign
// in, any other kind of account is told this page is for clients.

import type { Metadata } from "next";
import { connection } from "next/server";

import { resolvePublicPhotoPaths } from "../../../src/application/attorney-photo.ts";
import { getShellView } from "../../../src/application/shell.ts";
import {
  resolveSavedAttorneys,
  savedKeyOf,
} from "../../../src/application/saved-attorneys.ts";
import { DISCOVERY_SOURCES } from "../../../src/infrastructure/discovery/discovery-adapter.ts";
import { SUPABASE_SERVER_SESSION_SOURCE } from "../../../src/infrastructure/identity/server-session-source.ts";
import { logRequestEvent } from "../../../src/infrastructure/observability/request-log.ts";
import { SAVED_ATTORNEY_SOURCES } from "../../../src/infrastructure/workspaces/saved-attorney-adapter.ts";
import { ATTORNEY_PHOTO_SOURCES } from "../../../src/infrastructure/professional/attorney-photo-adapter.ts";
import { AttorneyCard } from "../../../src/presentation/attorney-card.tsx";
import {
  ClientAccount,
  ClientGate,
} from "../../../src/presentation/client-account.tsx";
import { Alert, AppLink } from "../../../src/presentation/design-system.tsx";
import { StrokeIcon } from "../../../src/presentation/stroke-icon.tsx";
import { SitePage } from "../../../src/presentation/site-chrome.tsx";
import { bookmarksFor } from "../../saved-bookmarks.tsx";
import { signOut } from "../../sign-in/actions.ts";

export const metadata: Metadata = {
  title: "Saved attorneys",
  robots: { index: false, follow: false },
};

export default async function ClientSavedPage() {
  // Access belongs to each request on the server; never prerender or cache it.
  await connection();
  const shell = await getShellView(SUPABASE_SERVER_SESSION_SOURCE);
  const view = await resolveSavedAttorneys(
    SAVED_ATTORNEY_SOURCES,
    DISCOVERY_SOURCES,
  );
  if (view.status === "sign-in-required") {
    return (
      <SitePage session={shell.session} signOut={signOut}>
        <ClientGate heading="Sign in to continue">
          <p className="sm muted">Sign in to see your saved attorneys.</p>
          <AppLink
            className="btn btn-ink"
            href="/sign-in?continuation=%2Fclient%2Fsaved"
          >
            Sign in
          </AppLink>
        </ClientGate>
      </SitePage>
    );
  }
  if (view.status === "denied") {
    return (
      <SitePage session={shell.session} signOut={signOut}>
        <ClientGate heading="Saved attorneys">
          <Alert tone="warning" title="Not available" role="status">
            Saved attorneys is part of a client account.
          </Alert>
        </ClientGate>
      </SitePage>
    );
  }
  if (view.status !== "ready") {
    await logRequestEvent("warn", "saved_attorneys.view_unavailable", {
      route: "/client/saved",
      outcome: view.status,
    });
    return (
      <SitePage session={shell.session} signOut={signOut}>
        <ClientAccount area="saved" heading="Saved attorneys">
          <Alert tone="error" title="Something went wrong" role="alert">
            Your saved attorneys could not be shown right now. Please try again
            later.
          </Alert>
        </ClientAccount>
      </SitePage>
    );
  }
  const photos = await resolvePublicPhotoPaths(
    ATTORNEY_PHOTO_SOURCES,
    view.cards.map((card) => card.attorney.attorneyId),
  );
  const bookmarks = await bookmarksFor(shell);
  const count = view.cards.length;
  return (
    <SitePage session={shell.session} signOut={signOut}>
      <ClientAccount area="saved" heading="Saved attorneys">
        {count === 0 ? (
          <section
            className="cx-card l-mt18-p40-28-dflex-fdcolumn-aicente-8ccc4d"
            aria-labelledby="saved-empty-h"
          >
            <span className="cx-ic" aria-hidden="true">
              <StrokeIcon
                size={18}
                strokeWidth="1.8"
                shapes={[
                  {
                    d: "M6.5 3.5h11a1 1 0 0 1 1 1V21l-6.5-4.2L5.5 21V4.5a1 1 0 0 1 1-1z",
                  },
                ]}
              />
            </span>
            <h2 className="h4 l-mt14" id="saved-empty-h">
              No saved attorneys yet
            </h2>
            <p className="sm muted l-mt4-mw460">
              Use the bookmark on an attorney’s card to keep them here while you
              compare.
            </p>
            <AppLink
              className="btn btn-ink btn-sm l-mt16"
              href="/find-an-attorney"
            >
              Find an attorney
            </AppLink>
          </section>
        ) : (
          <>
            <div className="cx-tools">
              <p className="sm muted" role="status">
                {count === 1 ? "1 saved attorney" : `${count} saved attorneys`}
              </p>
            </div>
            <div className="cx-cards">
              {view.cards.map(({ attorney, details, rating }) => (
                <AttorneyCard
                  key={savedKeyOf(attorney.attorneyId, attorney.jurisdictionId)}
                  entry={attorney}
                  jurisdictionName={attorney.jurisdictionName}
                  photoUrl={photos.get(attorney.attorneyId) ?? null}
                  details={details}
                  rating={rating}
                  profileHref={`/attorneys/${attorney.attorneyId}?jurisdiction=${attorney.jurisdictionId}`}
                  bookmark={bookmarks(
                    "card",
                    attorney.attorneyId,
                    attorney.jurisdictionId,
                    attorney.displayName,
                    "/client/saved",
                  )}
                />
              ))}
            </div>
          </>
        )}
      </ClientAccount>
    </SitePage>
  );
}
