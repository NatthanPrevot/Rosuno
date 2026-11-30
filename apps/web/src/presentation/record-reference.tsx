"use client";

// The design's record reference (DEV-001 release 4, pass 15a; HOSTED-UX-
// AUDIT X3): "Ref. 3F2A-91C0" in place of a full id, with a button that
// copies the full id. Display only: the full id is the record's own, the
// copy goes to the viewer's clipboard and nothing is sent or stored.

import { useState } from "react";

import { referenceOf } from "./code-labels.ts";

export function RecordReference({
  id,
  label = "Ref.",
}: {
  readonly id: string;
  readonly label?: string;
}) {
  const [copied, setCopied] = useState(false);
  return (
    <span className="rz-ref">
      <span className="num">{`${label} ${referenceOf(id)}`}</span>
      <button
        type="button"
        className="rz-ref-copy"
        aria-label={`Copy the full reference ${id}`}
        onClick={() => {
          try {
            void navigator.clipboard
              .writeText(id)
              .then(() => setCopied(true))
              .catch(() => setCopied(false));
          } catch {
            setCopied(false);
          }
        }}
      >
        {copied ? "Copied" : "Copy"}
      </button>
    </span>
  );
}
