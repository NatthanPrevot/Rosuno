"use client";

// The account avatar menu (DEV-001 release 6, pass 18b; the owner's
// direction: the header's Account and Sign out buttons give way to an
// account avatar menu, opened by hover or click on a desktop and by a tap on
// a phone, with the destinations of the account's type and no
// account-selection page).
//
// One avatar button (the account's initials) opens a menu: the account's
// name, email address and role, the destinations of its type (its own
// workspace first, then its other workspaces), Account, Notifications (where
// the area has a center) and Sign out (the caller's server action, the same
// form as before). A mouse opens it on hover and a click keeps it open; a
// tap or a click toggles it; the keyboard opens it with Enter, Space or the
// arrow keys and moves through it with the arrow keys, Home and End; Escape
// closes it and returns to the avatar; a click outside, leaving it with Tab
// and a new page close it.
//
// Presentation only: caller-supplied text and fixed first-party links; every
// destination decides its own access on the server. No storage, no fetch,
// and no inline style: the menu is hidden with the hidden attribute.

import { usePathname } from "next/navigation";
import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";

import type { AccountMenuView } from "./account-menu-view.ts";
import { AppLink, FormSubmit } from "./app-link.tsx";

type Opened = false | "hover" | "pinned";

// How long a mouse may leave the menu before it closes.
const HOVER_CLOSE_MS = 180;

export function AccountMenu({
  view,
  signOut,
  variant = "header",
}: {
  readonly view: AccountMenuView;
  readonly signOut: () => Promise<void>;
  // "header": the site header's avatar; "strip": the slim account strip's.
  readonly variant?: "header" | "strip";
}) {
  const [opened, setOpened] = useState<Opened>(false);
  const wrap = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const closing = useRef<ReturnType<typeof setTimeout> | null>(null);
  const focusOnOpen = useRef<"first" | "last" | null>(null);
  const id = useId();
  const pathname = usePathname();

  const cancelClose = () => {
    if (closing.current !== null) {
      clearTimeout(closing.current);
      closing.current = null;
    }
  };
  const close = useCallback((returnFocus: boolean) => {
    setOpened(false);
    if (returnFocus) {
      button.current?.focus();
    }
  }, []);
  const items = () =>
    Array.from(
      menu.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [],
    );

  // A new page closes the menu.
  useEffect(() => {
    setOpened(false);
  }, [pathname]);

  // A click or tap outside closes it.
  useEffect(() => {
    if (opened === false) {
      return;
    }
    const outside = (event: PointerEvent) => {
      if (!wrap.current?.contains(event.target as Node)) {
        setOpened(false);
      }
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [opened]);

  // Opened from the keyboard: the first or the last item takes the focus.
  useEffect(() => {
    if (opened !== false && focusOnOpen.current !== null) {
      const list = items();
      (focusOnOpen.current === "first"
        ? list[0]
        : list[list.length - 1]
      )?.focus();
      focusOnOpen.current = null;
    }
  }, [opened]);

  useEffect(() => cancelClose, []);

  const onButtonKey = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (
      event.key === "ArrowDown" ||
      event.key === "Enter" ||
      event.key === " "
    ) {
      event.preventDefault();
      focusOnOpen.current = "first";
      setOpened("pinned");
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      focusOnOpen.current = "last";
      setOpened("pinned");
    } else if (event.key === "Escape" && opened !== false) {
      event.preventDefault();
      close(true);
    }
  };

  const onMenuKey = (event: KeyboardEvent<HTMLDivElement>) => {
    const list = items();
    const at = list.indexOf(document.activeElement as HTMLElement);
    const move = (index: number) => {
      event.preventDefault();
      list[(index + list.length) % list.length]?.focus();
    };
    switch (event.key) {
      case "ArrowDown":
        move(at + 1);
        break;
      case "ArrowUp":
        move(at < 0 ? list.length - 1 : at - 1);
        break;
      case "Home":
        move(0);
        break;
      case "End":
        move(list.length - 1);
        break;
      case "Escape":
        event.preventDefault();
        close(true);
        break;
      case "Tab":
        setOpened(false);
        break;
    }
  };

  const open = opened !== false;
  return (
    <div
      className={`rz-am rz-am--${variant}`}
      ref={wrap}
      onPointerEnter={(event) => {
        if (event.pointerType !== "mouse") {
          return;
        }
        cancelClose();
        if (opened === false) {
          setOpened("hover");
        }
      }}
      onPointerLeave={(event) => {
        if (event.pointerType !== "mouse" || opened !== "hover") {
          return;
        }
        cancelClose();
        closing.current = setTimeout(() => {
          closing.current = null;
          setOpened((current) => (current === "hover" ? false : current));
        }, HOVER_CLOSE_MS);
      }}
    >
      <button
        type="button"
        ref={button}
        className={open ? "rz-am__btn on" : "rz-am__btn"}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={`${id}-menu`}
        aria-label={`Your account: ${view.name}`}
        onClick={() =>
          setOpened((current) => (current === "pinned" ? false : "pinned"))
        }
        onKeyDown={onButtonKey}
      >
        <span className="ini rz-am__ini" aria-hidden="true">
          {view.initials}
        </span>
      </button>
      <div
        className="rz-am__pop"
        id={`${id}-menu`}
        ref={menu}
        role="menu"
        aria-label="Your account"
        hidden={!open}
        onKeyDown={onMenuKey}
      >
        <div className="rz-am__head">
          <span className="ini rz-am__ini rz-am__ini--lg" aria-hidden="true">
            {view.initials}
          </span>
          <span className="rz-am__who">
            <span className="rz-am__name">{view.name}</span>
            {view.email === null ? null : (
              <span className="rz-am__email">{view.email}</span>
            )}
            <span className="rz-am__role">{view.role}</span>
          </span>
        </div>
        <div className="rz-am__list">
          {view.links.map((link) => (
            <AppLink
              className="rz-am__item"
              key={link.href}
              href={link.href}
              role="menuitem"
              tabIndex={-1}
            >
              {link.label}
            </AppLink>
          ))}
          <AppLink
            className="rz-am__item"
            href="/account"
            role="menuitem"
            tabIndex={-1}
          >
            Account
          </AppLink>
          {view.notificationsHref === null ? null : (
            <AppLink
              className="rz-am__item"
              href={view.notificationsHref}
              role="menuitem"
              tabIndex={-1}
            >
              Notifications
            </AppLink>
          )}
        </div>
        <form className="rz-am__out" action={signOut}>
          <FormSubmit
            className="rz-am__item rz-am__signout"
            role="menuitem"
            tabIndex={-1}
          >
            Sign out
          </FormSubmit>
        </form>
      </div>
    </div>
  );
}
