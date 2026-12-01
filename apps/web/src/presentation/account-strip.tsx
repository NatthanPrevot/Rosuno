// The signed-in account strip (DEV-001).
//
// One slim line at the top of every signed-in area (the client, attorney,
// staff and account pages), drawn by each area's layout from the
// centralized account standing (src/application/workspace-routing.ts): who
// is signed in (the account's name and email address), which role this area
// is used as, the account's other workspaces as fixed first-party links, the
// account page, and sign-out through the caller's server action.
//
// Presentation only: caller-supplied text and fixed first-party links. It
// reads nothing and decides nothing: every linked page decides its own access
// on the server. Nothing here writes an inline style.
//
// DEV-001 pass 8: the area's layout may hand over the notification bell (an
// area with a notification center: the client and attorney areas), drawn
// first among the links.

import { AppLink } from "./app-link.tsx";

export type AccountStripView = {
  readonly email: string;
  readonly displayName: string | null;
  // The role this area is used as, in words (for example "Attorney account").
  readonly role: string;
  // The account or application standing, in words, when there is one to say,
  // and the fixed page that shows it in full, when there is one.
  readonly standing: string | null;
  readonly standingHref: string | null;
  // The account's other workspaces, highest first.
  readonly workspaces: readonly {
    readonly href: string;
    readonly label: string;
  }[];
};

export function AccountStrip({
  view,
  signOut,
  notifications = null,
}: {
  readonly view: AccountStripView;
  readonly signOut: () => Promise<void>;
  readonly notifications?: React.ReactNode;
}) {
  return (
    <div className="rz rz-acct">
      <div className="rz-acct__in">
        <p className="rz-acct__who">
          <span className="rz-acct__role">{view.role}</span>
          <span className="rz-acct__as">
            Signed in as{" "}
            <b className="rz-acct__name">{view.displayName ?? view.email}</b>
            {view.displayName === null ? null : (
              <span className="rz-acct__email">{view.email}</span>
            )}
          </span>
          {view.standing === null ? null : view.standingHref === null ? (
            <span className="rz-acct__standing">{view.standing}</span>
          ) : (
            <AppLink className="rz-acct__standing" href={view.standingHref}>
              {view.standing}
            </AppLink>
          )}
        </p>
        <nav className="rz-acct__links" aria-label="Your account">
          {notifications}
          {view.workspaces.map((workspace) => (
            <AppLink
              className="rz-acct__link"
              key={workspace.href}
              href={workspace.href}
            >
              {workspace.label}
            </AppLink>
          ))}
          <AppLink className="rz-acct__link" href="/account">
            Account
          </AppLink>
          <form className="rz-acct__out" action={signOut}>
            <button className="rz-acct__btn" type="submit">
              Sign out
            </button>
          </form>
        </nav>
      </div>
    </div>
  );
}
