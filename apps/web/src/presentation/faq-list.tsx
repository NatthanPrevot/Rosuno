"use client";

// The design's questions and answers (DEV-001 release 6, pass 17b2;
// ForAttorneys.dc.html and Pages.dc.html "Help": the controlled accordion,
// the help search and the topic chips), for the public pages' fixed copy
// (src/presentation/public-pages.tsx, decision register row 37).
//
// Presentation only: the caller's fixed questions and answers; the open
// question, the search words and the chosen topic are this page's own state
// (nothing is stored, sent or read). A closed answer is not rendered, as in
// the design; the first question starts open. Where an answer's text is the
// counsel's to write, the design's placeholder marks it. No inline style.

import { useId, useState } from "react";

export type FaqEntry = {
  readonly question: string;
  // The answer's text ("" when it is only the counsel's text to come).
  readonly answer: string;
  // The topic of the counsel's text the answer still needs, if any.
  readonly counsel?: string;
};

function PlusMinus() {
  return (
    <span className="pm" aria-hidden="true">
      <svg
        width="13"
        height="13"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.2"
        strokeLinecap="round"
      >
        <path d="M12 5v14M5 12h14" />
      </svg>
    </span>
  );
}

export function FaqList({
  entries,
}: {
  readonly entries: readonly FaqEntry[];
}) {
  const [open, setOpen] = useState<number>(0);
  const id = useId();
  return (
    <div>
      {entries.map((entry, index) => {
        const on = open === index;
        return (
          <div className={on ? "qa open" : "qa"} key={entry.question}>
            <button
              type="button"
              aria-expanded={on ? "true" : "false"}
              aria-controls={on ? `${id}-${index}` : undefined}
              onClick={() => setOpen(on ? -1 : index)}
            >
              {entry.question}
              <PlusMinus />
            </button>
            {on ? (
              <p className="ans" id={`${id}-${index}`}>
                {entry.answer}
                {entry.counsel === undefined ? null : (
                  <>
                    {entry.answer === "" ? null : " "}
                    <span className="ph">{`[${entry.counsel} — counsel’s text]`}</span>
                  </>
                )}
              </p>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}

// The help center: a search over the questions and answers, the topic chips
// ("All" first) and the matching questions; none matching says so.
export function HelpTopics({
  categories,
  topics,
}: {
  readonly categories: readonly string[];
  readonly topics: readonly (FaqEntry & { readonly category: string })[];
}) {
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("All");
  const words = query.trim().toLowerCase();
  const shown = topics.filter(
    (topic) =>
      (category === "All" || topic.category === category) &&
      (words === "" ||
        `${topic.question} ${topic.answer}`.toLowerCase().includes(words)),
  );
  return (
    <>
      <label className="field rz-pp-search">
        <svg
          width="16"
          height="16"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.9"
          strokeLinecap="round"
          aria-hidden="true"
          className="rz-pp-search__ic"
        >
          <circle cx="11" cy="11" r="7" />
          <path d="m20 20-3.5-3.5" />
        </svg>
        <input
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Search help articles"
          aria-label="Search help"
        />
      </label>
      <div className="row rz-pp-chips" role="group" aria-label="Topics">
        {["All", ...categories].map((label) => (
          <button
            type="button"
            key={label}
            className={label === category ? "opt-chip on" : "opt-chip"}
            aria-pressed={label === category ? "true" : "false"}
            onClick={() => setCategory(label)}
          >
            {label}
          </button>
        ))}
      </div>
      <div className="rz-pp-faq">
        {shown.length === 0 ? (
          <div className="panel rz-pp-empty">
            <p className="h4">No articles match “{query.trim()}”</p>
            <p className="sm muted rz-pp-empty__tx">Try other words.</p>
          </div>
        ) : (
          <FaqList
            key={`${category}|${words}`}
            entries={shown.map(({ question, answer, counsel }) =>
              counsel === undefined
                ? { question, answer }
                : { question, answer, counsel },
            )}
          />
        )}
      </div>
    </>
  );
}
