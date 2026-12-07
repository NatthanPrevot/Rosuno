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
// otherwise, never prefetched, busy until the page is shown), and still a
// plain GET form without script. And the submit button of a server-action
// form (FormSubmit), busy from the moment it is pressed.
//
// Presentation only: it decides nothing about access. Every page it opens
// checks the request again on the server (its own step-up gate and use
// case), exactly as a full load does.

import Form from "next/form";
import Link, { useLinkStatus } from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useTransition,
  type ComponentProps,
  type ComponentPropsWithoutRef,
  type ReactNode,
} from "react";
import { useFormStatus } from "react-dom";

// Paths answered by a route handler or a static file, never by a page.
const NOT_A_PAGE: readonly RegExp[] = Object.freeze([
  /^\/api(?:[/?#]|$)/,
  /^\/appearance(?:[/?#]|$)/,
  /^\/auth(?:[/?#]|$)/,
  /^\/build-info(?:[/?#]|$)/,
  // DEV-001 release 6 (pass 17b): and the booking panel's start times.
  /^\/attorneys\/[^/?#]+\/(?:photo|starts)(?:[/?#]|$)/,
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
  const [pending, startTransition] = useTransition();
  return (
    <Form
      {...form}
      scroll={scroll}
      replace={replace}
      prefetch={false}
      aria-busy={pending ? true : form["aria-busy"]}
      data-busy={pending ? "" : undefined}
      onSubmit={(event) => {
        onSubmit?.(event);
        if (event.defaultPrevented) {
          return;
        }
        // The page is opened here (next/form's own way, with two
        // additions): inside a transition, so the form says it is busy
        // until the new page is shown, and with a named submit button's own
        // value, which next/form would leave out of the address (a form
        // choosing by its buttons: a filter row), exactly as the browser
        // sends it.
        const submitter = event.nativeEvent.submitter;
        if (
          submitter instanceof HTMLElement &&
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
        if (submitter instanceof HTMLButtonElement && submitter.name !== "") {
          fields.append(submitter.name, submitter.value);
        }
        address.search = fields.toString();
        const href = `${address.pathname}${address.search}${address.hash}`;
        startTransition(() => {
          if (replace === true) {
            router.replace(href, { scroll });
          } else {
            router.push(href, { scroll });
          }
        });
      }}
    />
  );
}

// DEV-001 release 6 (pass 17a; the owner's directive: immediate feedback
// when a button is pressed): the submit button of a form that posts to a
// server action. From the moment the form is submitted until its action
// answers (useFormStatus) it is disabled, says it is busy, may show its
// pending words, and carries the pending mark the stylesheet draws as the
// page's thin progress line. It decides nothing: the action and the page
// check everything again on the server. An idle button's markup is exactly
// the caller's button.
export type FormSubmitProps = Omit<
  ComponentProps<"button">,
  "type" | "style"
> & {
  // What the button says while its form's action runs (unset: its words).
  readonly pendingLabel?: ReactNode;
};

export function FormSubmit(props: FormSubmitProps) {
  const { pendingLabel, children, disabled, ...button } = props;
  const { pending } = useFormStatus();
  return (
    <button
      {...button}
      type="submit"
      disabled={pending ? true : disabled}
      aria-busy={pending ? true : button["aria-busy"]}
      data-busy={pending ? "" : undefined}
    >
      {pending && pendingLabel !== undefined ? pendingLabel : children}
    </button>
  );
}

// DEV-001 release 6 (pass 17a; Server Actions return their destination): a
// server action that has done its work answers with the page to open next
// (an address it chose on the server from its own fixed list) instead of
// redirecting, and its form opens that page here with the App Router
// (router.replace), once for each new answer. A redirect inside a Server
// Action is a document load on Staging (the access gate refuses Next's own
// re-fetch of the target). Without script the page says where to continue.
export function ActionDestination({
  to,
  label = "Continue",
}: {
  // The address the action answered with, or null before it answers.
  readonly to: string | null;
  readonly label?: string;
}) {
  const router = useRouter();
  const opened = useRef<string | null>(null);
  useEffect(() => {
    if (to !== null && to !== opened.current && isClientRoutable(to)) {
      opened.current = to;
      router.replace(to);
    }
  }, [to, router]);
  return to === null ? null : (
    <noscript>
      <a className="link sm" href={to}>
        {label}
      </a>
    </noscript>
  );
}

// DEV-001 release 6 (pass 17a; the owner's directive: workspace shells stay
// in place between views): the frame a workspace page draws around its own
// column. Where the area's layout already holds the frame (its sidebar or
// navigation persists across the area's pages, with its scroll and the
// presence's controls), the page draws only its column; anywhere else (a
// visitor the layout does not admit, or a page drawn on its own) it draws the
// whole frame exactly as before. The layout's frame is presentation only:
// every page still decides its own access on the server.
// "site": the public site frame (header and footer) the client layout keeps;
// "client": the client account's navigation; "attorney": the attorney
// workspace's sidebar; "applicant": the applicant's short sidebar of the
// same frame.
export type WorkspaceShell = "attorney" | "applicant" | "client" | "site";

const WorkspaceShellContext = createContext<readonly WorkspaceShell[]>([]);

export function WorkspaceShellProvider({
  shell,
  children,
}: {
  readonly shell: WorkspaceShell;
  readonly children: ReactNode;
}) {
  const held = useContext(WorkspaceShellContext);
  return (
    <WorkspaceShellContext.Provider value={[...held, shell]}>
      {children}
    </WorkspaceShellContext.Provider>
  );
}

export function ShellFrame({
  shell,
  frame,
  children,
}: {
  readonly shell: WorkspaceShell;
  // The whole frame as the page draws it on its own, its column included.
  readonly frame: ReactNode;
  // The page's own column, drawn alone inside the layout's frame.
  readonly children: ReactNode;
}) {
  const held = useContext(WorkspaceShellContext);
  return <>{held.includes(shell) ? children : frame}</>;
}
