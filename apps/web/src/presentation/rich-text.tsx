// DEV-001 release 6 staging fixes, phase P2: rich text from the consultation
// timing's words (consultation-timing-labels.ts): words as they are, and each
// time token as the server instant in the viewer's own zone with the zone's
// abbreviation (LocalTime "time"). Display only.

import { Fragment } from "react";

import type { Rich } from "./consultation-timing-labels.ts";
import { LocalTime } from "./local-time.tsx";

export function RichText({ text }: { readonly text: Rich }) {
  return (
    <>
      {text.map((part, index) =>
        typeof part === "string" ? (
          <Fragment key={index}>{part}</Fragment>
        ) : (
          <LocalTime
            key={index}
            at={new Date(part.at).toISOString()}
            style="time"
          />
        ),
      )}
    </>
  );
}
