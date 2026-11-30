"use client";

// The attorney's "Submitted" notice for a practice-area request (DEV-001
// hosted E2E r116 R10), on the pattern of the staff pages' "Recorded" notice
// (recorded-notice.tsx).
//
// Submitting or resubmitting a request takes its form off the refreshed page
// (the request is then with review staff), so the form could no longer say
// that it was sent. The form announces an applied answer when the server's
// answer arrives, before React commits the refreshed page, and the notice at
// the top of the page shows it until the attorney dismisses it. The notice
// says only that the request was sent; nothing is stored or sent.

import { useEffect, useState } from "react";

import { Alert } from "./design-system.tsx";

const SUBMITTED_EVENT = "rosuno:practice-area-submitted";

export type Submission = "submitted" | "resubmitted";

const NOTICES: Readonly<
  Record<Submission, { readonly title: string; readonly body: string }>
> = Object.freeze({
  submitted: {
    title: "Submitted for review",
    body: "Your request is with Rosuno review. Its status on this page shows where it stands.",
  },
  resubmitted: {
    title: "Resubmitted",
    body: "Your updated request is back with Rosuno review. Its status on this page shows where it stands.",
  },
});

// Wraps a server action for useActionState: an applied answer is announced
// to the page's notice as this submission, and the answer is returned
// unchanged.
export function announcingSubmission<State>(
  action: (previous: State, formData: FormData) => Promise<State>,
  applied: (state: State) => boolean,
  submission: Submission,
): (previous: State, formData: FormData) => Promise<State> {
  return async (previous, formData) => {
    const next = await action(previous, formData);
    if (applied(next)) {
      window.dispatchEvent(
        new CustomEvent(SUBMITTED_EVENT, { detail: submission }),
      );
    }
    return next;
  };
}

export function SubmittedNotice() {
  const [shown, setShown] = useState<Submission | null>(null);
  useEffect(() => {
    const show = (event: Event) =>
      setShown(
        event instanceof CustomEvent && event.detail === "resubmitted"
          ? "resubmitted"
          : "submitted",
      );
    window.addEventListener(SUBMITTED_EVENT, show);
    return () => window.removeEventListener(SUBMITTED_EVENT, show);
  }, []);
  if (shown === null) {
    return null;
  }
  const notice = NOTICES[shown];
  return (
    <Alert tone="success" title={notice.title} role="status">
      {notice.body}{" "}
      <button
        type="button"
        className="btn btn-line btn-sm"
        onClick={() => setShown(null)}
      >
        Dismiss
      </button>
    </Alert>
  );
}
