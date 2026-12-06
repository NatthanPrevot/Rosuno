"use client";

// The application's practice areas and specializations (DEV-001 release 6,
// pass 18a; the owner's directive of 2026-12-01: "a clean searchable
// multi-select. Each selected practice area should display its applicable
// specializations or subcategories as selectable options. Remove ...
// redundant add/save controls and nested forms." and "Simplified multi-state
// practice-area selection, with explicit confirmation of applicable
// jurisdictions"; Apply.dc.html step 3: each chosen area's specializations
// directly below it, saved as they are ticked).
//
// One searchable list of the practice areas Rosuno offers. Ticking an area
// saves it at once: one application draft per licensed jurisdiction Rosuno
// is open in (startRequests, the existing batch: each pair its own request,
// reviewed on its own); unticking withdraws those drafts (withdrawRequest).
// A chosen area opens its specializations as a tickable list right below
// it; each tick saves every draft of that area (saveRequest, carrying the
// draft's saved statement, answers and acknowledgments unchanged). "Applies
// to" names, once, the jurisdictions the choice applies to (each licensed
// jurisdiction Rosuno is open in, ticked and fixed) and those it can't (not
// open yet, or paused), with why. What configuration asks for an area (a
// statement, questions, acknowledgments, documents) is drawn under it only
// when configured, by the page (the slot for that area). No Add or Save
// button, no nested form; the server decides every request again.

import { useRouter } from "next/navigation";
import {
  useEffect,
  useMemo,
  useState,
  useTransition,
  type ReactNode,
} from "react";

import {
  INITIAL_PRACTICE_AREA_STATE,
  type Option,
  type PracticeAreaActionState,
  type Subcategory,
} from "../../../src/application/practice-areas.ts";
import { Alert } from "../../../src/presentation/design-system.tsx";
import { ConfiguredName } from "../../../src/presentation/test-configuration.tsx";
import { saveRequest, startRequests, withdrawRequest } from "./actions.ts";

export type SelectorJurisdiction = {
  readonly id: string;
  readonly name: string;
  readonly status: "open" | "waitlist" | "paused";
};

export type SelectorDraft = {
  readonly id: string;
  readonly jurisdictionId: string;
  readonly practiceAreaId: string;
  readonly statement: string | null;
  readonly answers: Readonly<Record<string, string>>;
  readonly acknowledgedKeys: readonly string[];
  readonly subcategoryIds: readonly string[];
};

// An area already sent or decided (not a draft): shown, not changeable.
export type SelectorHeld = {
  readonly practiceAreaId: string;
  readonly jurisdictionId: string;
  readonly status: string;
};

const matching = (label: string, query: string) =>
  label.toLowerCase().includes(query.trim().toLowerCase());

function failed(state: PracticeAreaActionState): boolean {
  if (state.status === "batch") {
    return state.results.some(
      (result) => result.saved !== "created" && result.saved !== "applied",
    );
  }
  return !(
    state.status === "outcome" &&
    (state.outcome === "applied" || state.outcome === "unchanged")
  );
}

export function PracticeAreaSelector({
  areas,
  subcategories,
  jurisdictions,
  drafts,
  held,
  editable,
  testEnvironment,
  requirements,
}: {
  readonly areas: readonly Option[];
  readonly subcategories: readonly Subcategory[];
  readonly jurisdictions: readonly SelectorJurisdiction[];
  readonly drafts: readonly SelectorDraft[];
  readonly held: readonly SelectorHeld[];
  readonly editable: boolean;
  readonly testEnvironment: boolean;
  // What configuration asks for each chosen area, drawn by the page.
  readonly requirements: Readonly<Record<string, ReactNode>>;
}) {
  const router = useRouter();
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [, startTransition] = useTransition();
  // Specializations ticked but not yet answered by the server, per area.
  const [pendingSubs, setPendingSubs] = useState<
    Readonly<Record<string, readonly string[]>>
  >({});
  useEffect(() => {
    setPendingSubs({});
  }, [drafts]);

  const open = jurisdictions.filter((j) => j.status === "open");
  const closed = jurisdictions.filter((j) => j.status !== "open");
  const draftsOf = (area: string) =>
    drafts.filter((draft) => draft.practiceAreaId === area);
  const heldOf = (area: string) =>
    held.filter((entry) => entry.practiceAreaId === area);
  const chosen = useMemo(
    () => [
      ...new Set([
        ...drafts.map((draft) => draft.practiceAreaId),
        ...held.map((entry) => entry.practiceAreaId),
      ]),
    ],
    [drafts, held],
  );
  const label = (area: string) =>
    areas.find((entry) => entry.value === area)?.label ?? "Practice area";
  const shown = areas.filter((area) => matching(area.label, query));

  const run = (key: string, work: () => Promise<boolean>) => {
    setBusy(key);
    setProblem(null);
    startTransition(async () => {
      try {
        const ok = await work();
        if (!ok) {
          setProblem(
            "That change couldn't be saved. Reload the page to see your practice areas, then try again.",
          );
        }
      } catch {
        setProblem(
          "That change couldn't be saved right now. Please try again.",
        );
      } finally {
        setBusy(null);
        router.refresh();
      }
    });
  };

  const start = (area: string, among: readonly SelectorJurisdiction[]) =>
    run(`area-${area}`, async () => {
      const form = new FormData();
      for (const j of among) {
        form.append("area", `${j.id}:${area}`);
      }
      return !failed(await startRequests(INITIAL_PRACTICE_AREA_STATE, form));
    });

  const remove = (area: string) =>
    run(`area-${area}`, async () => {
      let ok = true;
      for (const draft of draftsOf(area)) {
        const form = new FormData();
        form.set("request", draft.id);
        const state = await withdrawRequest(INITIAL_PRACTICE_AREA_STATE, form);
        ok = ok && !failed(state);
      }
      return ok;
    });

  const toggleArea = (area: string) => {
    if (!editable || busy !== null || heldOf(area).length > 0) {
      return;
    }
    if (draftsOf(area).length > 0) {
      remove(area);
    } else if (open.length > 0) {
      start(area, open);
    }
  };

  const toggleSub = (area: string, sub: string) => {
    if (!editable || busy !== null) {
      return;
    }
    const list = draftsOf(area);
    const now =
      pendingSubs[area] ?? list[0]?.subcategoryIds ?? ([] as readonly string[]);
    const next = now.includes(sub)
      ? now.filter((id) => id !== sub)
      : [...now, sub];
    setPendingSubs((all) => ({ ...all, [area]: next }));
    run(`sub-${area}`, async () => {
      let ok = true;
      for (const draft of list) {
        const form = new FormData();
        form.set("request", draft.id);
        form.set("statement", draft.statement ?? "");
        for (const [key, value] of Object.entries(draft.answers)) {
          form.set(`answer.${key}`, value);
        }
        for (const key of draft.acknowledgedKeys) {
          form.set(`ack.${key}`, "yes");
        }
        for (const id of next) {
          form.append("subcategory", id);
        }
        ok =
          ok && !failed(await saveRequest(INITIAL_PRACTICE_AREA_STATE, form));
      }
      return ok;
    });
  };

  return (
    <div className="rz rz-pas">
      <fieldset className="rz-pas__applies">
        <legend className="fl">Applies to</legend>
        {open.length === 0 ? (
          <p className="xs muted">
            None of the states where you&apos;re licensed is open on Rosuno yet,
            so practice areas can&apos;t be chosen there for now.
          </p>
        ) : (
          <div className="rz-pas__states">
            {open.map((j) => (
              <label className="check" key={j.id}>
                <input type="checkbox" checked readOnly disabled />
                <span className="sm">{j.name}</span>
              </label>
            ))}
          </div>
        )}
        <p className="xs subtle">
          {open.length > 1
            ? "Each practice area you choose applies to every state above, and Rosuno reviews it in each one separately."
            : open.length === 1
              ? `The practice areas you choose apply to ${open[0].name}, where Rosuno reviews each one.`
              : null}
        </p>
        {closed.length === 0 ? null : (
          <ul className="rz-pas__closed">
            {closed.map((j) => (
              <li className="xs" key={j.id}>
                <b>{j.name}</b>
                {j.status === "waitlist"
                  ? ": not open on Rosuno yet, so practice areas can't be chosen there until it opens."
                  : ": Rosuno has paused new requests there for now."}
              </li>
            ))}
          </ul>
        )}
      </fieldset>

      <div className="fld">
        <span className="fl">
          Practice areas <span className="opt-t">Choose all that apply</span>
        </span>
        <div className="msel rz-pas__msel">
          <div className="rz-pa-toks">
            {chosen.length === 0 ? (
              <span className="xs subtle">None selected yet</span>
            ) : (
              chosen.map((area) => (
                <span className="tok" key={area}>
                  <span>
                    <ConfiguredName
                      name={label(area)}
                      testEnvironment={testEnvironment}
                    />
                  </span>
                </span>
              ))
            )}
          </div>
          <label className="field rz-pa-find">
            <input
              type="search"
              value={query}
              onChange={(event) => setQuery(event.currentTarget.value)}
              placeholder="Search practice areas"
              aria-label="Search practice areas"
            />
          </label>
          <div className="msel-list rz-pa-list">
            {shown.map((area) => {
              const isHeld = heldOf(area.value).length > 0;
              const isChosen = isHeld || draftsOf(area.value).length > 0;
              return (
                <label className="check" key={area.value}>
                  <input
                    type="checkbox"
                    checked={isChosen}
                    disabled={
                      !editable ||
                      isHeld ||
                      busy !== null ||
                      (!isChosen && open.length === 0)
                    }
                    onChange={() => toggleArea(area.value)}
                  />
                  <span className="sm">
                    <ConfiguredName
                      name={area.label}
                      testEnvironment={testEnvironment}
                    />
                    {busy === `area-${area.value}` ? (
                      <span className="xs subtle"> Saving…</span>
                    ) : null}
                  </span>
                </label>
              );
            })}
            {areas.length === 0 ? (
              <p className="xs subtle">
                Rosuno hasn&apos;t set up practice areas yet.
              </p>
            ) : shown.length === 0 ? (
              <p className="xs subtle">No matches.</p>
            ) : null}
          </div>
        </div>
      </div>

      {problem === null ? null : (
        <Alert tone="error" title="Not saved" role="alert">
          {problem}
        </Alert>
      )}

      {chosen.map((area) => {
        const list = draftsOf(area);
        const heldHere = heldOf(area);
        const subs = subcategories.filter(
          (sub) => sub.practiceAreaId === area && sub.active,
        );
        const ticked =
          pendingSubs[area] ??
          list[0]?.subcategoryIds ??
          ([] as readonly string[]);
        const missing = open.filter(
          (j) =>
            list.length > 0 &&
            !list.some((draft) => draft.jurisdictionId === j.id) &&
            !heldHere.some((entry) => entry.jurisdictionId === j.id),
        );
        return (
          <section
            className="rz-pas__area"
            key={area}
            aria-labelledby={`pas-${area}`}
          >
            <div className="row between rz-pas__areah">
              <b className="sm" id={`pas-${area}`}>
                <ConfiguredName
                  name={label(area)}
                  testEnvironment={testEnvironment}
                />
              </b>
              {heldHere.length > 0 ? (
                <span className="pill muted">Sent for review</span>
              ) : busy === `sub-${area}` ? (
                <span className="xs subtle" role="status">
                  Saving…
                </span>
              ) : (
                <span className="xs subtle">Saved</span>
              )}
            </div>
            {missing.length === 0 || !editable ? null : (
              <p className="xs rz-pas__more">
                {`Not applied in ${missing.map((j) => j.name).join(", ")} yet. `}
                <button
                  type="button"
                  className="link xs"
                  disabled={busy !== null}
                  onClick={() => start(area, missing)}
                >
                  Apply there too
                </button>
              </p>
            )}
            {subs.length === 0 || list.length === 0 ? null : (
              <div
                className="rz-pas__subs"
                role="group"
                aria-label={`${label(area)} specializations`}
              >
                <span className="xs subtle">
                  Specializations · optional, choose any that apply
                </span>
                <div className="msel-list rz-pa-list">
                  {subs.map((sub) => (
                    <label className="check" key={sub.id}>
                      <input
                        type="checkbox"
                        checked={ticked.includes(sub.id)}
                        disabled={!editable || busy !== null}
                        onChange={() => toggleSub(area, sub.id)}
                      />
                      <span className="sm">
                        <ConfiguredName
                          name={sub.name}
                          testEnvironment={testEnvironment}
                        />
                      </span>
                    </label>
                  ))}
                </div>
              </div>
            )}
            {requirements[area] ?? null}
          </section>
        );
      })}
    </div>
  );
}
