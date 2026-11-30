"use client";

// The profile's biography with the design's "Read more" (DEV-001 release 4,
// pass 15c; Profile.dc.html: the About section clamps a long biography to
// four lines and offers Read more / Show less).
//
// Presentation only: the caller's text, shown whole or clamped by a fixed
// class; a short biography shows no control. Nothing is read or stored.

import { useState } from "react";

// A biography longer than this shows clamped first.
const LONG_BIO = 360;

export function ProfileBio({ text }: { readonly text: string }) {
  const [open, setOpen] = useState(false);
  const long = text.length > LONG_BIO;
  return (
    <>
      <p
        className={
          long && !open
            ? "body prose-pl clamp4 rz-pf-bio"
            : "body prose-pl rz-pf-bio"
        }
      >
        {text}
      </p>
      {long ? (
        <button
          type="button"
          className="link sm rz-pf-more"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          {open ? "Show less" : "Read more"}
        </button>
      ) : null}
    </>
  );
}
