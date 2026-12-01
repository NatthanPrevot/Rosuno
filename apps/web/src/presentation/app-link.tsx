"use client";

// DEV-001 release 6 (pass 17a; the owner's directive: client-side
// navigation, immediate feedback, safe prefetching): the one first-party
// link of the interface.
//
// A link to one of the application's own pages navigates with the App
// Router (next/link): no document reload, the layouts and their state stay
// mounted, and Back and Forward are served from the router's cache. It
// prefetches only on intent (the pointer over it, keyboard focus or a
// touch), never because it became visible, so a page full of links asks the
// server nothing until the visitor shows where they are going (each
// prefetch passes the access gate and renders a dynamic page). While its
// navigation is pending it carries a pending mark (useLinkStatus) that the
// stylesheet turns into the link's own busy state and the page's thin
// progress line; nothing is written inline (the Content-Security-Policy
// refuses inline styles, style-src 'self').
//
// Everything else stays a plain anchor and a full navigation: a route
// handler (sign-in confirmation, provider callbacks, appearance files,
// photos, document previews, build information), a static file, a hash on
// the same page, another origin, a download, or a link that opens another
// browsing context. Those are never prefetched (a route handler prefetched
// as a page answered nothing and hung in the test copy).
//
// Its counterpart for a search or filter form (AppForm, next/form): a GET
// form whose submission opens the page with the form's fields as its query
// through the App Router (the scroll position kept unless the caller says
// otherwise, never prefetched), and still a plain GET form without script.
//
// Presentation only: it decides nothing about access. Every page it opens
// checks the request again on the server (its own step-up gate and use
// case), exactly as a full load does.

import Form from "next/form";
import Link, { useLinkStatus } from "next/link";
import { usePathname, useRouter } from "next/navigation";
import type { ComponentProps, ComponentPropsWithoutRef } from "react";

// Paths answered by a route handler or a static file, never by a page.
const NOT_A_PAGE: readonly RegExp[] = Object.freeze([
  /^\/api(?:[/?#]|$)/,
  /^\/appearance(?:[/?#]|$)/,
  /^\/auth(?:[/?#]|$)/,
  /^\/build-info(?:[/?#]|$)/,
  /^\/attorneys\/[^/?#]+\/photo(?:[/?#]|$)/,
  /^\/staff\/verification\/documents(?:[/?#]|$)/,
  /^\/_next(?:[/?#]|$)/,
  /^\/(?:fonts|images)(?:[/?#]|$)/,
  // A last path segment with a file extension (favicon.svg, robots.txt).
  /^[^?#]*\/[^/?#]+\.[A-Za-z0-9]+(?:[?#]|$)/,
]);

// Whether an address is one of the application's own pages, which the App
// Router can open without a document load: a same-origin absolute path (not
// a protocol-relative "//host" address) that no route handler or static
// file answers.
export function isClientRoutable(href: string): boolean {
  if (typeof href !== "string" || !href.startsWith("/")) {
    return false;
  }
  if (href.startsWith("//") || href.startsWith("/\\")) {
    return false;
  }
  return !NOT_A_PAGE.some((pattern) => pattern.test(href));
}

// Whether an address only changes the query of the page already shown (a
// tab, a filter, a list's open record): such a view switch keeps the scroll
// position unless the caller says otherwise. An address with a hash keeps
// the router's own hash scrolling.
export function isSamePageView(href: string, pathname: string | null): boolean {
  if (pathname === null || href.includes("#")) {
    return false;
  }
  const query = href.indexOf("?");
  return (query === -1 ? href : href.slice(0, query)) === pathname;
}

// The pending mark, rendered only while this link's navigation is pending
// (useLinkStatus reads the nearest link), so an idle link's markup is
// exactly the anchor and its content.
function PendingMark() {
  const { pending } = useLinkStatus();
  return pending ? (
    <span className="rz-nav-pending" aria-hidden="true"></span>
  ) : null;
}

// An inline style is never taken (the Content-Security-Policy refuses it).
export type AppLinkProps = Omit<
  ComponentPropsWithoutRef<"a">,
  "href" | "style"
> & {
  readonly href: string;
  // false keeps the scroll position: an in-page view switch (a tab, a
  // filter, a panel) rather than a new page. Unset, a link that changes only
  // the current page's query keeps it (isSamePageView) and any other link
  // shows the new page from its top.
  readonly scroll?: boolean;
  // true replaces the current history entry (a view switch the visitor
  // would not want to step back through).
  readonly replace?: boolean;
};

export function AppLink(props: AppLinkProps) {
  // The anchor's own attributes, href among them, in the caller's order.
  const { scroll, replace, ...anchor } = props;
  const { href, children, onMouseEnter, onFocus, onTouchStart } = anchor;
  const router = useRouter();
  const pathname = usePathname();
  if (
    !isClientRoutable(href) ||
    anchor.download !== undefined ||
    (anchor.target !== undefined && anchor.target !== "_self")
  ) {
    return <a {...anchor} />;
  }
  // Prefetch on intent only: the router keeps one entry per address, so
  // hovering again asks nothing new while that entry is fresh.
  const intend = () => {
    try {
      router.prefetch(href);
    } catch {
      // A prefetch is only a head start; the click still navigates.
    }
  };
  return (
    <Link
      {...anchor}
      prefetch={false}
      scroll={scroll ?? (isSamePageView(href, pathname) ? false : undefined)}
      replace={replace}
      onMouseEnter={(event) => {
        onMouseEnter?.(event);
        intend();
      }}
      onFocus={(event) => {
        onFocus?.(event);
        intend();
      }}
      onTouchStart={(event) => {
        onTouchStart?.(event);
        intend();
      }}
    >
      {children}
      <PendingMark />
    </Link>
  );
}

// An inline style is never taken; the method is always GET (the HTML
// default: next/form sends no method attribute).
export type AppFormProps = Omit<
  ComponentProps<"form">,
  "action" | "method" | "style" | "encType" | "target"
> & {
  // The page the form opens (a fixed first-party path).
  readonly action: string;
  // Unset, the scroll position is kept: a filter or search updates the page
  // it sits on.
  readonly scroll?: boolean;
  readonly replace?: boolean;
};

export function AppForm(props: AppFormProps) {
  const { scroll = false, replace, onSubmit, ...form } = props;
  const router = useRouter();
  return (
    <Form
      {...form}
      scroll={scroll}
      replace={replace}
      prefetch={false}
      onSubmit={(event) => {
        onSubmit?.(event);
        if (event.defaultPrevented) {
          return;
        }
        // next/form leaves a named submit button's own value out of the
        // address; a form choosing by its buttons (a filter row) is opened
        // here with that value, exactly as the browser would send it.
        const submitter = event.nativeEvent.submitter;
        if (
          !(submitter instanceof HTMLButtonElement) ||
          submitter.name === "" ||
          submitter.hasAttribute("formaction")
        ) {
          return;
        }
        event.preventDefault();
        const address = new URL(form.action, window.location.href);
        const fields = new URLSearchParams();
        for (const [name, value] of new FormData(event.currentTarget)) {
          if (typeof value === "string") {
            fields.append(name, value);
          }
        }
        fields.append(submitter.name, submitter.value);
        address.search = fields.toString();
        const href = `${address.pathname}${address.search}${address.hash}`;
        if (replace === true) {
          router.replace(href, { scroll });
        } else {
          router.push(href, { scroll });
        }
      }}
    />
  );
}
