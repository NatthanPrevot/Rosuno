"use client";

// The notification bell's popover (DEV-001 release 6, pass 18b; the owner's
// direction and the reference's signed-in header, Main.dc.html cx-bellwrap:
// the bell opens the latest notifications with unread marks and "View
// all").
//
// The bell (the count of the account's unread in-app Notifications, "9+"
// above nine, as the area's layout read it through the notification
// center's own use case) opens a dialog listing the latest notifications the
// same read answered, newest first, each a link to its own page (or the
// center), unread ones marked; All and Unread filter the list; "View all"
// opens the area's notification center, which marks the shown ones read as
// before. Escape, the scrim (a click outside), leaving it with Tab and a new
// page close it; Escape returns to the bell.
//
// Display only: values the caller read and fixed first-party links. Nothing
// is marked read here. On the notification center itself the badge is not
// drawn, and leaving the center asks the router to draw the current page
// afresh once (router.refresh), as the bell did. No storage, no fetch, no
// timer and no inline style.

import { usePathname, useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";

import type { PopoverEntry } from "./account-menu-view.ts";
import { AppLink } from "./app-link.tsx";
import { LocalTime } from "./local-time.tsx";
import {
  badgeText,
  type NotificationCenterPath,
} from "./notification-bell.tsx";

export function NotificationPopover({
  href,
  unread,
  entries,
  variant = "header",
  unreadLabel = "Unread",
}: {
  readonly href: NotificationCenterPath;
  // DEV-001 release 6 (pass 18d): the word for an entry still needing the
  // reader ("Open" for the staff notifications, which are work waiting).
  readonly unreadLabel?: "Unread" | "Open";
  readonly unread: number;
  // null: the latest could not be read (the popover says so).
  readonly entries: readonly PopoverEntry[] | null;
  // "header": the site header's bell; "strip": the slim account strip's.
  readonly variant?: "header" | "strip";
}) {
  const pathname = usePathname();
  const router = useRouter();
  const previous = useRef(pathname);
  const [open, setOpen] = useState(false);
  const [onlyUnread, setOnlyUnread] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const bell = useRef<HTMLButtonElement>(null);
  const dialog = useRef<HTMLDivElement>(null);
  const id = useId();

  useEffect(() => {
    if (previous.current === href && pathname !== href) {
      router.refresh();
    }
    previous.current = pathname;
    setOpen(false);
  }, [pathname, href, router]);

  useEffect(() => {
    if (open) {
      dialog.current?.focus();
    }
  }, [open]);

  const close = (returnFocus: boolean) => {
    setOpen(false);
    if (returnFocus) {
      bell.current?.focus();
    }
  };
  const onKey = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key === "Escape" && open) {
      event.preventDefault();
      close(true);
    }
  };

  const onCenter = pathname === href;
  const badge = onCenter ? null : badgeText(unread);
  const listed = entries ?? [];
  const shown = onlyUnread ? listed.filter((entry) => entry.unread) : listed;
  return (
    <div
      className="cx-bellwrap"
      ref={wrap}
      onBlur={(event) => {
        if (open && !wrap.current?.contains(event.relatedTarget as Node)) {
          setOpen(false);
        }
      }}
    >
      <button
        type="button"
        ref={bell}
        className={`cx-bell${variant === "strip" ? " rz-acct__bell" : ""}${open ? " on" : ""}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={`${id}-pop`}
        aria-label={
          badge === null
            ? "Notifications"
            : `Notifications, ${unread} ${unreadLabel.toLowerCase()}`
        }
        onClick={() => setOpen((current) => !current)}
        onKeyDown={onKey}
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
      </button>
      {open ? (
        <>
          <div
            className="cx-bellscrim"
            aria-hidden="true"
            onClick={() => close(false)}
          />
          <div
            className="cx-pop"
            id={`${id}-pop`}
            ref={dialog}
            role="dialog"
            aria-label="Notifications"
            tabIndex={-1}
            onKeyDown={onKey}
          >
            <div className="cx-poph">
              <h2 className="cx-popt">Notifications</h2>
              <div className="cx-popseg" role="group" aria-label="Show">
                <button
                  type="button"
                  className={onlyUnread ? undefined : "on"}
                  aria-pressed={!onlyUnread}
                  onClick={() => setOnlyUnread(false)}
                >
                  All
                </button>
                <button
                  type="button"
                  className={onlyUnread ? "on" : undefined}
                  aria-pressed={onlyUnread}
                  onClick={() => setOnlyUnread(true)}
                >
                  {unreadLabel}
                  {unread > 0 ? ` (${badgeText(unread)})` : ""}
                </button>
              </div>
            </div>
            <div className="cx-poplist">
              {shown.map((entry) => (
                <AppLink
                  className={entry.unread ? "cx-nrow unread" : "cx-nrow"}
                  key={entry.id}
                  href={entry.href}
                >
                  <span className="ndot" aria-hidden="true" />
                  <span
                    className={entry.critical ? "nic no" : "nic"}
                    aria-hidden="true"
                  >
                    <svg
                      width="16"
                      height="16"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    >
                      <path d="M6 9.5a6 6 0 0 1 12 0c0 4.6 1.6 6.3 2.4 7H3.6C4.4 15.8 6 14.1 6 9.5z"></path>
                    </svg>
                  </span>
                  <span className="cx-ntext">
                    <span className="nt">
                      {entry.unread ? (
                        <span className="sr-only">{`${unreadLabel}: `}</span>
                      ) : null}
                      {entry.title}
                    </span>
                    <span className="nd">
                      <LocalTime at={entry.createdAt} style="day-time" />
                    </span>
                  </span>
                </AppLink>
              ))}
              {shown.length === 0 ? (
                <p className="cx-popempty">
                  {entries === null
                    ? "Your latest notifications can’t be shown here right now."
                    : onlyUnread
                      ? `No ${unreadLabel.toLowerCase()} notifications.`
                      : "No notifications yet."}
                </p>
              ) : null}
            </div>
            <div className="cx-popf">
              <AppLink className="cx-plink" href={href}>
                View all notifications
              </AppLink>
            </div>
          </div>
        </>
      ) : null}
    </div>
  );
}
