"use client";

// The bookmark that saves or removes an attorney (DEV-001; AttorneyCard.dc.html
// `button.save` and Profile.dc.html's Save button, drawn from the client's own
// saved list).
//
// Presentation of one control: pressed when the attorney is saved, flipped at
// once while the server answers and put back if it does not. The save itself
// is the server action's; a refusal (the 50-attorney limit, an attorney no
// longer listed, anything unreadable) is said beside the control, never
// silently dropped.

import { useOptimistic, useState, useTransition } from "react";

import { setSavedAttorneyAction } from "./actions.ts";

type Props = {
  readonly attorneyId: string;
  readonly jurisdictionId: string;
  readonly name: string;
  readonly saved: boolean;
  // "card": the portrait's corner; "profile": the profile's outline button.
  readonly variant: "card" | "profile";
};

const MESSAGES: Readonly<Record<string, string>> = Object.freeze({
  limit: "You can save up to 50 attorneys. Remove one to save another.",
  unlisted: "This attorney can’t be saved right now.",
  denied: "Only client accounts can save attorneys.",
  invalid: "This attorney can’t be saved right now.",
  unavailable: "That didn’t save. Please try again.",
});

function BookmarkIcon({ size, fill }: { size: number; fill: boolean }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill={fill ? "currentColor" : "none"}
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M6.5 3.5h11a1 1 0 0 1 1 1V21l-6.5-4.2L5.5 21V4.5a1 1 0 0 1 1-1z" />
    </svg>
  );
}

export function SaveAttorneyButton({
  attorneyId,
  jurisdictionId,
  name,
  saved,
  variant,
}: Props) {
  const [optimistic, setOptimistic] = useOptimistic(saved);
  const [, start] = useTransition();
  const [note, setNote] = useState<string | null>(null);

  function toggle() {
    const next = !optimistic;
    setNote(null);
    start(async () => {
      setOptimistic(next);
      const form = new FormData();
      form.set("attorney", attorneyId);
      form.set("jurisdiction", jurisdictionId);
      form.set("save", next ? "on" : "off");
      const state = await setSavedAttorneyAction(form);
      if (state.status !== "saved" && state.status !== "removed") {
        setNote(
          state.status === "unchanged"
            ? null
            : (MESSAGES[state.status] ?? null),
        );
      }
    });
  }

  const label = optimistic ? `Remove ${name} from saved` : `Save ${name}`;
  return (
    <>
      {variant === "card" ? (
        <button
          type="button"
          className={optimistic ? "save on" : "save"}
          aria-label={label}
          aria-pressed={optimistic}
          onClick={toggle}
        >
          <BookmarkIcon size={16} fill={optimistic} />
        </button>
      ) : (
        <button
          type="button"
          className="btn btn-line btn-sm rz-pf-save"
          aria-pressed={optimistic}
          aria-label={label}
          onClick={toggle}
        >
          <BookmarkIcon size={13} fill={optimistic} />
          <span>{optimistic ? "Saved" : "Save"}</span>
        </button>
      )}
      <span
        className={variant === "card" ? "save-note" : "save-note inline"}
        role="status"
      >
        {note}
      </span>
    </>
  );
}
