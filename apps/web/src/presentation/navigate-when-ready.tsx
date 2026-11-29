"use client";

// DEV-001 pass 3 (N-C10; Request.dc.html: "you'll be taken to the
// consultation room"): when a page that was waiting learns, through its own
// fresh server render, an address it did not have when it was first shown
// (a Talk Now Request's Consultation once the attorney accepted), the
// browser goes there once. Opened with the address already known, the page
// stays where it is. The address is the server's own; nothing is decided
// here.

import { useRouter } from "next/navigation";
import { useEffect, useRef } from "react";

export function NavigateWhenReady({ to }: { readonly to: string | null }) {
  const router = useRouter();
  const initial = useRef(to);
  const done = useRef(false);
  useEffect(() => {
    if (initial.current === null && to !== null && !done.current) {
      done.current = true;
      router.replace(to);
    }
  }, [to, router]);
  return null;
}
