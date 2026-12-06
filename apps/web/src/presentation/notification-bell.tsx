"use client";

// The notification bell of the signed-in account strip (DEV-001 pass 8; the
// owner's UI/UX design, Main.dc.html cx-bell with its badge; PASS3 NOT-1):
// a link to the area's own notification center with the count of the
// account's unread in-app Notifications ("9+" above nine), as the area's
// layout read it on the server through the center's own use case.
//
// Display only: a fixed first-party link the caller names and a count the
// caller read. On the notification center itself the badge is not drawn
// (opening the center marks the shown ones read). No storage, no fetch, no
// timer and no inline style.
//
// DEV-001 release 6 (pass 17a): the area's layout stays mounted between its
// pages (the App Router), so the count it read is not read again by the next
// page by itself; leaving the notification center asks the router to draw
// the current page afresh once (router.refresh), so the count is the
// server's again.

import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef } from "react";

import { AppLink } from "./app-link.tsx";

export const NOTIFICATION_CENTERS = Object.freeze([
  "/client/notifications",
  "/attorney/notifications",
  // DEV-001 release 6 (pass 18d): the staff notifications (the work waiting
  // in the caller's scope; nothing is marked read).
  "/staff/notifications",
] as const);
export type NotificationCenterPath = (typeof NOTIFICATION_CENTERS)[number];

export function badgeText(unread: number): string | null {
  return unread <= 0 ? null : unread > 9 ? "9+" : String(unread);
}

export function NotificationBell({
  href,
  unread,
}: {
  readonly href: NotificationCenterPath;
  readonly unread: number;
}) {
  const pathname = usePathname();
  const router = useRouter();
  const previous = useRef(pathname);
  useEffect(() => {
    if (previous.current === href && pathname !== href) {
      router.refresh();
    }
    previous.current = pathname;
  }, [pathname, href, router]);
  const badge = pathname === href ? null : badgeText(unread);
  return (
    <AppLink
      className="cx-bell rz-acct__bell"
      href={href}
      aria-label={
        badge === null ? "Notifications" : `Notifications, ${unread} unread`
      }
    >
      <svg
        width="19"
        height="19"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M6 9.5a6 6 0 0 1 12 0c0 4.6 1.6 6.3 2.4 7H3.6C4.4 15.8 6 14.1 6 9.5z"></path>
        <path d="M10 20a2.2 2.2 0 0 0 4 0"></path>
      </svg>
      {badge === null ? null : (
        <span className="cx-bdg" aria-hidden="true">
          {badge}
        </span>
      )}
    </AppLink>
  );
}
