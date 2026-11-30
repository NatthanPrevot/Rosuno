"use client";

// The staff pages' "Recorded" notice (DEV-001 hosted E2E D7; first added for
// the verification review, hosted-test D5).
//
// A staff form whose change was recorded announces it, and the notice at the
// top of the page shows it until the reviewer dismisses it. The announcement
// is made when the server's answer arrives, before React commits the
// refreshed page, because the decided form may then be gone (an approved
// stage, a decided request, a suspended attorney) and could no longer say so
// itself. The notice says only that a change and its audit record were
// saved; nothing is stored or sent.

import { useEffect, useState } from "react";

import { Alert } from "./design-system.tsx";

const RECORDED_EVENT = "rosuno:staff-recorded";

// Wraps a server action for useActionState: a recorded answer is announced
// to the page's notice, and the answer is returned unchanged.
export function announcing<State>(
  action: (previous: State, formData: FormData) => Promise<State>,
  recorded: (state: State) => boolean,
): (previous: State, formData: FormData) => Promise<State> {
  return async (previous, formData) => {
    const next = await action(previous, formData);
    if (recorded(next)) {
      window.dispatchEvent(new Event(RECORDED_EVENT));
    }
    return next;
  };
}

export function RecordedNotice() {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const show = () => setShown(true);
    window.addEventListener(RECORDED_EVENT, show);
    return () => window.removeEventListener(RECORDED_EVENT, show);
  }, []);
  return shown ? (
    <Alert tone="success" title="Recorded" role="status">
      The change and its audit record were saved; the record below shows it.{" "}
      <button type="button" className="st-link" onClick={() => setShown(false)}>
        Dismiss
      </button>
    </Alert>
  ) : null;
}
