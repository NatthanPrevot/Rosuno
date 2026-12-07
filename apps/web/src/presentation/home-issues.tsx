"use client";

// The home page's "Browse by legal issue" explorer (DEV-001 pass 6; the
// owner's UI/UX design, Home.dc.html: a vertical tab list of the legal
// issues beside one panel).
//
// The tabs are the active catalogue areas the public discovery read answers,
// in the catalogue's own neutral order; nothing is featured. Each area's
// one-line summary and its example situations come from the practice-area
// presentation configuration the owner enters on the staff catalogue; with
// none configured, the panel shows the area and its links without examples.
// Every link is a first-party path built on the server. ARIA tabs with
// roving focus: the arrow keys, Home and End move the selection, and the
// panel follows; nothing is fetched. Without script the first area's panel
// and its links still work, and every area stays reachable through the
// finder and the directory.

import { useRef, useState, type KeyboardEvent } from "react";
import { AppLink } from "./app-link.tsx";

export type LegalIssue = {
  readonly id: string;
  readonly name: string;
  readonly summary: string | null;
  readonly examples: readonly string[];
  readonly directoryHref: string;
};

// The tab a key moves to from the current one (wrapping at both ends), or
// null for any other key.
export function nextTabIndex(
  current: number,
  key: string,
  count: number,
): number | null {
  if (count <= 0) {
    return null;
  }
  switch (key) {
    case "ArrowDown":
    case "ArrowRight":
      return (current + 1) % count;
    case "ArrowUp":
    case "ArrowLeft":
      return (current - 1 + count) % count;
    case "Home":
      return 0;
    case "End":
      return count - 1;
    default:
      return null;
  }
}

function ArrowIcon({ size }: { readonly size: number }) {
  return (
    <svg
      className="go"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M5 12h14M13 6l6 6-6 6" />
    </svg>
  );
}

function CompassIcon() {
  return (
    <svg
      width="15"
      height="15"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <circle cx="12" cy="12" r="9" />
      <path d="m15.5 8.5-2.2 4.8-4.8 2.2 2.2-4.8z" />
    </svg>
  );
}

export function LegalIssueExplorer({
  areas,
}: {
  readonly areas: readonly LegalIssue[];
}) {
  const [selected, setSelected] = useState(0);
  const tabs = useRef<(HTMLButtonElement | null)[]>([]);
  const index = Math.min(selected, Math.max(areas.length - 1, 0));
  const current = areas[index];
  if (current === undefined) {
    return null;
  }

  function onKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
    const next = nextTabIndex(index, event.key, areas.length);
    if (next === null) {
      return;
    }
    event.preventDefault();
    setSelected(next);
    tabs.current[next]?.focus();
  }

  return (
    <div className="l-dgrid-cols340-mm0-1fr-g20-mt44">
      <div
        className="xtabs"
        data-rz="home.issues.grid"
        role="tablist"
        aria-label="Legal issues"
        aria-orientation="vertical"
      >
        {areas.map((area, i) => (
          <button
            key={area.id}
            ref={(element) => {
              tabs.current[i] = element;
            }}
            type="button"
            role="tab"
            id={`issue-tab-${i}`}
            aria-controls="issue-panel"
            aria-selected={i === index ? "true" : "false"}
            tabIndex={i === index ? 0 : -1}
            className={i === index ? "xtab on" : "xtab"}
            onClick={() => setSelected(i)}
            onKeyDown={onKeyDown}
          >
            <span className="stack l-g1-minw0" data-rz="home.issues.tile">
              <span className="l-fff-display-fs16-fw600-ls0_012em">
                {area.name}
              </span>
              {area.summary === null ? null : (
                <span className="xs subtle">{area.summary}</span>
              )}
            </span>
            <ArrowIcon size={16} />
          </button>
        ))}
      </div>
      <div
        className="panel stack l-p32-32-28"
        role="tabpanel"
        id="issue-panel"
        aria-labelledby={`issue-tab-${index}`}
      >
        <span className="kicker">{current.name}</span>
        {current.examples.length === 0 ? null : (
          <>
            <p className="h3 l-mt8">Situations people often start with</p>
            <div className="l-dgrid-cols1fr-1fr-g10-mt22">
              {current.examples.map((example) => (
                <AppLink
                  className="sit"
                  key={example}
                  href={current.directoryHref}
                >
                  <span>“{example}”</span>
                  <svg
                    width="16"
                    height="16"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.9"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <path d="M5 12h14M13 6l6 6-6 6" />
                  </svg>
                </AppLink>
              ))}
            </div>
          </>
        )}
        <div className="row between l-mtauto-pt26-g24">
          <div className="row l-g16">
            <AppLink className="btn btn-ink" href={current.directoryHref}>
              <span>See {current.name} attorneys</span>
              <ArrowIcon size={15} />
            </AppLink>
            <AppLink className="link sm" href="/client/intakes">
              <CompassIcon />
              Help me find an attorney
            </AppLink>
          </div>
          <span className="xs subtle rz-issue-note">
            Examples only — choosing an area isn’t legal advice or a legal
            classification.
          </span>
        </div>
      </div>
    </div>
  );
}
