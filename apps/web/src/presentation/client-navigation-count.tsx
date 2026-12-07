"use client";

// The design's count beside "My consultations" in the client account
// navigation (DEV-001 pass 10; PASS3 C-ONB-3; Client.dc.html `.cx-ct`;
// screenshot 10's "1 pending").
//
// The client layout reads the first page of the client's own open Requests
// once (the Talk Now bar's read, client_requests('open'), which re-verifies
// the client) and hands this provider the count of those still awaiting the
// attorney's answer ("25+" when another page follows), or none. Each client
// page's navigation shows it through PendingChip; nothing is counted, read,
// stored or decided here, and without a count no chip is shown.

import { createContext, useContext, type ReactNode } from "react";

const PendingCount = createContext<string | null>(null);

export function ClientPendingCount({
  pending,
  children,
}: {
  // The count to show, or null for none.
  readonly pending: string | null;
  readonly children: ReactNode;
}) {
  return (
    <PendingCount.Provider value={pending}>{children}</PendingCount.Provider>
  );
}

// DEV-001 release 6 pass 18e: the chip shows the number, as the design's
// `.cx-ct` does, and keeps the word for assistive technology, so "My
// consultations" is no longer cut short in the navigation.
export function PendingChip() {
  const pending = useContext(PendingCount);
  return pending === null ? null : (
    <span className="cx-ct">
      {pending}
      <span className="cx-ct__word"> pending</span>
    </span>
  );
}

// DEV-001 release 6 (pass 17b2; Main.dc.html's signed-in client header): the
// same count in the header beside My consultations, as the design's pill.
export function PendingPill() {
  const pending = useContext(PendingCount);
  return pending === null ? null : (
    <span className="pill pending rz-hdr-pend">{`${pending} pending`}</span>
  );
}
