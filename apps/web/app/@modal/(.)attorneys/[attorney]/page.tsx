// The attorney profile as the reference's dialog over the list it was opened
// from (DEV-001 release 6, pass 17b; the owner's directive: "the expanded
// profile layout; independent profile and booking-panel scrolling"; Builder
// decision: the profile opens as a modal over Browse or Home through an
// intercepting route, with Escape and backdrop close, a focus trap and focus
// return, while a direct link keeps the full page).
//
// A navigation inside the application to /attorneys/<id> (a card, its
// actions, the Review's Edit) is drawn here, in the root layout's dialog
// slot, over the page it came from; a load of that address (a reload, a
// shared link) draws app/attorneys/[attorney]/page.tsx instead. The profile
// itself is the shared ProfileScreen: the same server reads and the same
// booking panel. Rendered on the server for every request.

import { connection } from "next/server";

import { bookmarksFor } from "../../../saved-bookmarks.tsx";
import { getShellView } from "../../../../src/application/shell.ts";
import { SUPABASE_SERVER_SESSION_SOURCE } from "../../../../src/infrastructure/identity/server-session-source.ts";

import {
  ProfileScreen,
  ProfileUnavailable,
  type ProfileQuery,
} from "../../../(public)/attorneys/[attorney]/profile-screen.tsx";
import {
  ProfileClose,
  ProfileModal,
} from "../../../../src/presentation/profile-modal.tsx";

export default async function AttorneyProfileDialog({
  params,
  searchParams,
}: {
  readonly params: Promise<{ readonly attorney: string }>;
  readonly searchParams: Promise<ProfileQuery>;
}) {
  await connection();
  const { attorney } = await params;
  const query = await searchParams;
  const bookmarks = await bookmarksFor(
    await getShellView(SUPABASE_SERVER_SESSION_SOURCE),
  );
  return (
    <ProfileModal>
      <ProfileScreen
        attorney={attorney}
        query={query}
        frame="modal"
        bookmark={(attorneyId, jurisdictionId, name, path) =>
          bookmarks("profile", attorneyId, jurisdictionId, name, path)
        }
        close={<ProfileClose />}
        title={(name) => (
          <h2 className="h2 l-fs32-mt12" id="profile-dialog-title">
            {name}
          </h2>
        )}
        unavailable={
          <div
            className="modal rz-pm-unavailable"
            role="dialog"
            aria-modal="true"
            aria-label="Attorney profile"
            id="pm-dialog"
          >
            <ProfileClose />
            <ProfileUnavailable />
          </div>
        }
      />
    </ProfileModal>
  );
}
