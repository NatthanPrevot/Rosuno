"use client";

// DEV-001 release 6 staging fixes (F6; the owner's decision: the browser's
// time zone is the default): for an attorney with no preferred time zone
// recorded, the browser's own zone is saved once, after the workspace has
// rendered (nothing waits for it). The server checks the zone and saves it
// only while none is recorded, so a zone the attorney chose is never
// replaced; a failure is silent and asked again on a later visit.

import { useEffect, useRef } from "react";

import { saveBrowserZone } from "./schedule/actions.ts";

export function AttorneyZoneDefault() {
  const sent = useRef(false);
  useEffect(() => {
    if (sent.current) {
      return;
    }
    sent.current = true;
    let zone = "";
    try {
      zone = Intl.DateTimeFormat().resolvedOptions().timeZone ?? "";
    } catch {
      return;
    }
    if (zone === "") {
      return;
    }
    const form = new FormData();
    form.set("timezone", zone);
    saveBrowserZone(form).catch(() => undefined);
  }, []);
  return null;
}
