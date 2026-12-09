"use client";

// Share an attorney's profile (DEV-001): the device's own share sheet where
// there is one, otherwise the profile's address copied to the clipboard. The
// address is the profile's public page for the jurisdiction shown (no
// filters, chosen length or time), so it carries nothing about the sharer.

import { useState } from "react";

type Props = {
  readonly path: string;
  readonly name: string;
  readonly text: string;
};

export function ShareProfile({ path, name, text }: Props) {
  const [note, setNote] = useState<string | null>(null);

  async function share() {
    const url = window.location.origin + path;
    setNote(null);
    try {
      if (typeof navigator.share === "function") {
        await navigator.share({ title: name, text, url });
        return;
      }
      await navigator.clipboard.writeText(url);
      setNote("Link copied");
    } catch (error) {
      // Closing the share sheet is not an error.
      if (error instanceof DOMException && error.name === "AbortError") {
        return;
      }
      setNote("Couldn’t copy the link");
    }
  }

  return (
    <>
      <button
        type="button"
        className="btn btn-line btn-sm rz-pf-save"
        onClick={share}
        aria-label={`Share ${name}’s profile`}
      >
        <svg
          width="13"
          height="13"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M12 15V4M8 8l4-4 4 4M5 13v5a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-5" />
        </svg>
        <span>Share</span>
      </button>
      <span className="save-note inline" role="status">
        {note}
      </span>
    </>
  );
}
