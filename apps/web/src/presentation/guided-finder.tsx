"use client";

// "Help me find an attorney" (DEV-001 release 6, pass 17b; Guided.dc.html
// 15-125: the reference's three-step dialog, `.gm` with `.gm-h`, `.gm-b`
// and `.gm-f`; Builder decision: it works for a visitor who is not signed in
// as a pre-filter of the directory that is not saved, and is saved as a
// legal matter only after sign-in, through the existing intake creation).
//
// Presentation only, over the public directory's own choices (the listed
// practice areas with their summaries as the staff catalogue entered them,
// and the listed jurisdictions). The answers stay in this page's state:
// nothing is stored, sent or decided here. "Show attorneys" opens the
// directory with the answers as its own filters (a practice area, a
// jurisdiction and Available now, Scheduled or any), where the server checks
// each again and never broadens an unknown one; "Save as a legal matter"
// opens the client's Legal matters (sign-in first for a visitor), where a
// legal matter is created only by the client's own submission. Nothing here
// ranks or recommends an attorney.

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";

import { AppLink } from "./app-link.tsx";

export type GuidedArea = {
  readonly id: string;
  readonly name: string;
  readonly summary: string | null;
};

export type GuidedJurisdiction = { readonly id: string; readonly name: string };

type Timing = "asap" | "schedule" | "either";

const TITLES = Object.freeze([
  "What would you like help with?",
  "Which state is connected to your legal matter?",
  "When would you like to speak?",
]);
const SUBTITLES = Object.freeze([
  "Choose the closest match. You can change it later.",
  "Choose the state where something happened, where you live, or where a court is.",
  "You can still choose either option later.",
]);
const TIMES: readonly (readonly [Timing, string, string])[] = Object.freeze([
  [
    "asap",
    "As soon as possible",
    "Show attorneys who are available to talk now",
  ],
  [
    "schedule",
    "Schedule a time",
    "Show attorneys with open times on their calendar",
  ],
  ["either", "Either is fine", "Show both"],
]);

function CloseIcon() {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      aria-hidden="true"
    >
      <path d="M6 6l12 12M18 6 6 18" />
    </svg>
  );
}

function CheckIcon() {
  return (
    <svg
      width="11"
      height="11"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="3.4"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="m5 12.5 4.5 4.5L19 7" />
    </svg>
  );
}

function ArrowIcon({ back }: { readonly back: boolean }) {
  return (
    <svg
      width="15"
      height="15"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={back ? "M19 12H5M11 6l-6 6 6 6" : "M5 12h14M13 6l6 6-6 6"} />
    </svg>
  );
}

function HelpIcon() {
  return (
    <svg
      className="rz-gm-icon"
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <circle cx="12" cy="12" r="9" />
      <path d="M9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .9-1 1.6v.6M12 17h.01" />
    </svg>
  );
}

function InfoIcon() {
  return (
    <svg
      className="rz-gm-icon"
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
      <path d="M12 11v5M12 8h.01" />
    </svg>
  );
}

// The directory address the answers choose (only what was answered).
export function guidedDirectoryHref(answers: {
  readonly area: string | null;
  readonly jurisdiction: string | null;
  readonly timing: Timing | null;
}): string {
  const query = [
    ...(answers.jurisdiction === null
      ? []
      : [`jurisdiction=${answers.jurisdiction}`]),
    ...(answers.area === null ? [] : [`practice_area=${answers.area}`]),
    ...(answers.timing === "asap"
      ? ["availability=instant"]
      : answers.timing === "schedule"
        ? ["availability=scheduled"]
        : []),
  ];
  return query.length === 0
    ? "/find-an-attorney"
    : `/find-an-attorney?${query.join("&")}`;
}

export function GuidedFinder({
  areas,
  jurisdictions,
  signedIn,
  closeHref,
}: {
  readonly areas: readonly GuidedArea[];
  readonly jurisdictions: readonly GuidedJurisdiction[];
  readonly signedIn: boolean;
  // Where closing goes (the page it was opened from, or the directory).
  readonly closeHref: string;
}) {
  const router = useRouter();
  const [step, setStep] = useState(1);
  const [area, setArea] = useState<string | null>(null);
  const [jurisdiction, setJurisdiction] = useState<string | null>(
    jurisdictions.length === 1 ? jurisdictions[0].id : null,
  );
  const [timing, setTiming] = useState<Timing | null>(null);
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    title.current?.focus({ preventScroll: true });
    document.querySelector(".gm-b")?.scrollTo({ top: 0 });
  }, [step]);
  const answers = {
    area: area === "unsure" ? null : area,
    jurisdiction: jurisdiction === "unsure" ? null : jurisdiction,
    timing,
  };
  const finish = () => router.push(guidedDirectoryHref(answers));
  const answered =
    step === 1
      ? area !== null
      : step === 2
        ? jurisdiction !== null
        : timing !== null;
  const close = () => router.push(closeHref);
  return (
    <div className="rz rz-gm-page">
      <div
        className="scrim fit rz-gm-scrim"
        onClick={(event) => {
          if (event.target === event.currentTarget) {
            close();
          }
        }}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.stopPropagation();
            close();
          }
        }}
      >
        <div
          className="gm"
          id="gm-dialog"
          role="dialog"
          aria-modal="true"
          aria-labelledby="gm-title"
        >
          <div className="gm-h">
            <div className="row between rz-gm-top">
              <span className="xs subtle l-fw500">{`Help me find an attorney · Step ${step} of 3`}</span>
              <span className="gprog" aria-hidden="true">
                {[1, 2, 3].map((n) => (
                  <i className={n <= step ? "on" : undefined} key={n} />
                ))}
              </span>
            </div>
            <h2
              className="h3 rz-gm-title"
              id="gm-title"
              tabIndex={-1}
              ref={title}
            >
              {TITLES[step - 1]}
            </h2>
            <p className="sm muted l-mt4">{SUBTITLES[step - 1]}</p>
            <button
              type="button"
              className="mclose rz-gm-close"
              id="gm-close"
              onClick={close}
              aria-label="Close"
            >
              <CloseIcon />
            </button>
          </div>
          <div className="gm-b">
            {step === 1 ? (
              <>
                {areas.length === 0 ? (
                  <p className="sm muted">No legal issues are listed yet.</p>
                ) : (
                  <div
                    className="rz-gm-areas"
                    role="radiogroup"
                    aria-label="Practice area"
                  >
                    {areas.map((entry) => (
                      <button
                        type="button"
                        role="radio"
                        key={entry.id}
                        className={entry.id === area ? "gcard on" : "gcard"}
                        aria-checked={entry.id === area}
                        onClick={() => setArea(entry.id)}
                      >
                        <span className="sm l-fw600">{entry.name}</span>
                        {entry.summary === null ? null : (
                          <span className="xs subtle">{entry.summary}</span>
                        )}
                      </button>
                    ))}
                  </div>
                )}
                <button
                  type="button"
                  role="radio"
                  className={
                    area === "unsure"
                      ? "gcard row rz-gm-unsure on"
                      : "gcard row rz-gm-unsure"
                  }
                  aria-checked={area === "unsure"}
                  onClick={() => setArea("unsure")}
                >
                  <HelpIcon />
                  <span className="stack l-g1">
                    <span className="sm l-fw600">Not sure</span>
                    <span className="xs subtle">
                      See attorneys in every practice area
                    </span>
                  </span>
                </button>
              </>
            ) : step === 2 ? (
              <>
                <div
                  className="stack l-g8"
                  role="radiogroup"
                  aria-label="State connected to your legal matter"
                >
                  {[...jurisdictions, { id: "unsure", name: "Not sure" }].map(
                    (entry) => (
                      <button
                        type="button"
                        role="radio"
                        key={entry.id}
                        className={
                          entry.id === jurisdiction
                            ? "gcard row rz-gm-row on"
                            : "gcard row rz-gm-row"
                        }
                        aria-checked={entry.id === jurisdiction}
                        onClick={() => setJurisdiction(entry.id)}
                      >
                        <span className="cbx" aria-hidden="true">
                          <CheckIcon />
                        </span>
                        <span className="sm l-fw600">{entry.name}</span>
                      </button>
                    ),
                  )}
                </div>
                <div className="row rz-gm-note">
                  <InfoIcon />
                  <p className="xs subtle">
                    This is context for browsing. It doesn’t decide which
                    state’s law applies. An attorney licensed in one state isn’t
                    necessarily licensed in others — each profile shows where
                    they’re licensed.
                  </p>
                </div>
              </>
            ) : (
              <>
                <div
                  className="stack l-g8"
                  role="radiogroup"
                  aria-label="When would you like to speak"
                >
                  {TIMES.map(([key, label, detail]) => (
                    <button
                      type="button"
                      role="radio"
                      key={key}
                      className={
                        key === timing ? "radio-card on" : "radio-card"
                      }
                      aria-checked={key === timing}
                      onClick={() => setTiming(key)}
                    >
                      <span className="rd" />
                      <span className="stack l-g1">
                        <span className="sm l-fw600">{label}</span>
                        <span className="xs subtle">{detail}</span>
                      </span>
                    </button>
                  ))}
                </div>
                <div className="well rz-gm-well">
                  <p className="xs subtle">
                    Next you’ll see attorneys that match your answers. Rosuno
                    doesn’t recommend or rank attorneys — you compare and
                    choose. Your answers aren’t saved unless you save them as a
                    legal matter.
                  </p>
                  <AppLink
                    className="link xs l-mt6"
                    href={
                      signedIn
                        ? "/client/intakes"
                        : "/sign-in?continuation=%2Fclient%2Fintakes"
                    }
                  >
                    {signedIn
                      ? "Save as a legal matter"
                      : "Sign in to save as a legal matter"}
                  </AppLink>
                </div>
              </>
            )}
          </div>
          <div className="gm-f">
            {step > 1 ? (
              <button
                type="button"
                className="btn btn-line"
                onClick={() => setStep(step - 1)}
              >
                <ArrowIcon back />
                Back
              </button>
            ) : null}
            <button
              type="button"
              className="btn btn-quiet"
              onClick={() => (step < 3 ? setStep(step + 1) : finish())}
            >
              {step < 3 ? "Skip this question" : "Skip and show attorneys"}
            </button>
            <span className="xs subtle l-mlauto">
              {answered ? "" : "Optional"}
            </span>
            <button
              type="button"
              className="btn btn-ink"
              onClick={() => (step < 3 ? setStep(step + 1) : finish())}
            >
              {step < 3 ? "Continue" : "Show attorneys"}
              <ArrowIcon back={false} />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
