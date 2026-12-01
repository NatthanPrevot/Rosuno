"use client";

// The attorney profile as the reference's dialog over the list it was opened
// from (DEV-001 release 6, pass 17b; Profile.dc.html 15-17, 196-206 and
// 360-372: `.scrim.fit > .pm2[role=dialog][aria-modal]`).
//
// Presentation only, around the server's own profile (the intercepting route
// app/@modal/(.)attorneys/[attorney]): Escape and a press on the scrim close
// it (the router's Back, so the list underneath keeps its scroll position
// and the address returns to the list's own), focus moves to its close
// control when it opens, Tab stays inside it, and focus returns to the
// control that opened it when it closes. The page behind does not scroll
// while it is open (a class on the document element; no inline style).
// Nothing is decided here.

import { useRouter } from "next/navigation";
import { useEffect, useRef, type ReactNode } from "react";

const FOCUSABLE =
  'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])';

export function ProfileModal({ children }: { readonly children: ReactNode }) {
  const router = useRouter();
  const opener = useRef<Element | null>(null);
  useEffect(() => {
    opener.current = document.activeElement;
    document.documentElement.classList.add("rz-modal-open");
    const timer = window.setTimeout(() => {
      document.getElementById("pm-close")?.focus({ preventScroll: true });
    }, 30);
    return () => {
      window.clearTimeout(timer);
      document.documentElement.classList.remove("rz-modal-open");
      const back = opener.current;
      window.setTimeout(() => {
        if (back instanceof HTMLElement && back.isConnected) {
          back.focus({ preventScroll: true });
        }
      }, 0);
    };
  }, []);
  return (
    <div className="rz rz-pm-layer">
      <div
        className="scrim fit"
        onClick={(event) => {
          if (event.target === event.currentTarget) {
            router.back();
          }
        }}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.stopPropagation();
            router.back();
            return;
          }
          if (event.key !== "Tab") {
            return;
          }
          const root = document.getElementById("pm-dialog");
          if (root === null) {
            return;
          }
          const focusable = [
            ...root.querySelectorAll<HTMLElement>(FOCUSABLE),
          ].filter(
            (element) =>
              !(element as HTMLButtonElement).disabled &&
              element.offsetParent !== null,
          );
          if (focusable.length === 0) {
            return;
          }
          const first = focusable[0];
          const last = focusable[focusable.length - 1];
          if (event.shiftKey && document.activeElement === first) {
            event.preventDefault();
            last.focus();
          } else if (!event.shiftKey && document.activeElement === last) {
            event.preventDefault();
            first.focus();
          }
        }}
      >
        {children}
      </div>
    </div>
  );
}

// The dialog's close control (the reference's `.mclose#pm-close`).
export function ProfileClose() {
  const router = useRouter();
  return (
    <button
      type="button"
      className="mclose rz-pm-close"
      id="pm-close"
      aria-label="Close profile"
      onClick={() => router.back()}
    >
      <svg
        width="16"
        height="16"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        aria-hidden="true"
      >
        <path d="M6 6l12 12M18 6 6 18" />
      </svg>
    </button>
  );
}
