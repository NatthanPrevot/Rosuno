// The account menu's and the notification popover's views (DEV-001 release
// 6, pass 18b; the owner's direction: the header's Account and Sign out
// buttons give way to an account avatar menu with the destinations of the
// account's type, and the bell opens the latest notifications with "View
// all").
//
// Presentation only, and server-safe (no "use client"): the layouts build
// these plain values from what they already read on the server (the
// centralized account standing, the notification center's own use cases)
// and hand them to the client components (account-menu.tsx,
// notification-popover.tsx). Nothing here reads, stores or decides access:
// every destination decides its own on the server.

import type { CenterEntry } from "../application/notification-center.ts";
import { clientAccountViewOf } from "./client-account.tsx";
import { NOTIFICATION_LABELS } from "./communication-labels.ts";

export type MenuLink = {
  readonly href: string;
  readonly label: string;
};

export type AccountMenuView = {
  // The account's initials, drawn in the avatar.
  readonly initials: string;
  // The display name, or the email address without one.
  readonly name: string;
  // The email address under the name (null when the name is the address).
  readonly email: string | null;
  // The role the area is used as, in words ("Client account").
  readonly role: string;
  // The destinations of the account's type, its own workspace first.
  readonly links: readonly MenuLink[];
  // The area's notification center, when the area has one.
  readonly notificationsHref: string | null;
};

export function accountMenuViewOf(
  account: {
    readonly displayName: string | null;
    readonly email: string;
    readonly role: string;
  },
  links: readonly MenuLink[],
  notificationsHref: string | null = null,
): AccountMenuView {
  const view = clientAccountViewOf(account.displayName, account.email);
  return Object.freeze({
    initials: view.initials,
    name: view.name,
    email: account.displayName === null ? null : account.email,
    role: account.role,
    links: Object.freeze(
      links.map((link) =>
        Object.freeze({ href: link.href, label: link.label }),
      ),
    ),
    notificationsHref,
  });
}

// The latest notifications the popover lists (of the newest the center
// shows).
export const POPOVER_ENTRIES = 8;

export type PopoverEntry = {
  readonly id: string;
  readonly title: string;
  readonly createdAt: string;
  // The notification's own link, or the center when it has none.
  readonly href: string;
  // Unread: among the newest `unread` the center has not yet marked read
  // (opening the center marks every one it shows read at once, so the
  // unread ones are always the newest).
  readonly unread: boolean;
  readonly critical: boolean;
};

export function popoverEntriesOf(
  entries: readonly CenterEntry[],
  unread: number,
  centerHref: string,
): readonly PopoverEntry[] {
  return Object.freeze(
    entries.slice(0, POPOVER_ENTRIES).map((entry, index) =>
      Object.freeze({
        id: entry.id,
        title: NOTIFICATION_LABELS[entry.type],
        createdAt: entry.createdAt,
        href: entry.linkPath ?? centerHref,
        unread: index < unread,
        critical: entry.critical,
      }),
    ),
  );
}
