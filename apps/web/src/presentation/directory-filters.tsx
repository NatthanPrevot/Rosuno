"use client";

// The directory's filter bar (DEV-001 pass 6; the owner's UI/UX design,
// Browse.dc.html: the availability segments and the filter menus).
//
// One first-party GET form back to /find-an-attorney with only the
// directory's own query values: availability (segmented radios), practice
// area, the jurisdiction (required; no "Any") and, when the jurisdiction's
// platform and fee configuration answers them, the offered type, length and
// a listed-price ceiling (the design's presets, only for a currency that has
// them). Every choice is a radio, so the form works without script; with
// script a choice submits at once, one menu is open at a time, and Escape or
// a click outside closes it. Choices the server did not offer are never
// shown; there is no sort, ranking or name search. No inline style, timer,
// storage or network call.
//
// DEV-001 release 6 (pass 17b2; Browse.dc.html has no Search button): every
// choice applies at once through the App Router (AppForm: the address is the
// filters' own, so Back and a shared link show the same list), and the
// Search button exists only without script (inside noscript), where a choice
// cannot submit by itself.

import {
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";

import { AppForm } from "./app-link.tsx";
import { durationText, modalityText, moneyText } from "./request-labels.ts";

export type FilterChoice = {
  readonly value: string;
  readonly label: string;
};

export type DirectoryFilterProps = {
  readonly jurisdictions: readonly FilterChoice[];
  readonly practiceAreas: readonly FilterChoice[];
  // The refinement menus' choices, or null (no refinement menus).
  readonly options: {
    readonly currency: string;
    readonly modalities: readonly string[];
    readonly durations: readonly number[];
    readonly priceCeilings: readonly number[];
  } | null;
  readonly selected: {
    readonly jurisdiction: string | null;
    readonly practiceArea: string | null;
    readonly availability: "any" | "instant" | "scheduled";
    readonly modality: string | null;
    readonly duration: number | null;
    readonly maxPrice: number | null;
  };
};

const AVAILABILITY: readonly FilterChoice[] = Object.freeze([
  { value: "any", label: "Any time" },
  { value: "instant", label: "Available now" },
  { value: "scheduled", label: "Schedule" },
]);

// The menus a bar shows, each with its "Any" choice first where it has one.
// The jurisdiction has no "Any": without one the server asks for it (the
// radios are not marked required, so a closed menu never blocks the form).
export function filterMenus({
  jurisdictions,
  practiceAreas,
  options,
}: Pick<
  DirectoryFilterProps,
  "jurisdictions" | "practiceAreas" | "options"
>): readonly {
  readonly name: string;
  readonly label: string;
  readonly choices: readonly FilterChoice[];
  readonly required: boolean;
  readonly hint: string | null;
}[] {
  const any = { value: "", label: "Any" };
  const menus: {
    name: string;
    label: string;
    choices: readonly FilterChoice[];
    required: boolean;
    hint: string | null;
  }[] = [
    {
      name: "practice_area",
      label: "Practice area",
      choices: [any, ...practiceAreas],
      required: false,
      // DEV-001 release 6 (pass 18d): the filter lists only areas with a
      // listed attorney; with none, it says so.
      hint:
        practiceAreas.length === 0
          ? "No practice area has a listed attorney yet."
          : null,
    },
    {
      name: "jurisdiction",
      label: "Licensed in",
      choices: [...jurisdictions],
      required: true,
      hint: null,
    },
  ];
  if (options === null) {
    return menus;
  }
  if (options.modalities.length > 0) {
    menus.push({
      name: "modality",
      label: "Type",
      choices: [
        any,
        ...options.modalities.map((code) => ({
          value: code,
          label: modalityText(code),
        })),
      ],
      required: false,
      hint: null,
    });
  }
  if (options.durations.length > 0) {
    menus.push({
      name: "duration",
      label: "Length",
      choices: [
        any,
        ...options.durations.map((minutes) => ({
          value: String(minutes),
          label: durationText(minutes),
        })),
      ],
      required: false,
      hint: null,
    });
  }
  if (options.priceCeilings.length > 0) {
    menus.push({
      name: "max_price",
      label: "Price",
      choices: [
        any,
        ...options.priceCeilings.map((minor) => ({
          value: String(minor),
          label: `Up to ${moneyText(minor, options.currency)}`,
        })),
      ],
      required: false,
      hint: "A listed price at or below this, for the type and length you choose",
    });
  }
  return menus;
}

function Chevron() {
  return (
    <svg
      width="12"
      height="12"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="m6 9 6 6 6-6" />
    </svg>
  );
}

function Check() {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.4"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="m5 12.5 4.5 4.5L19 7" />
    </svg>
  );
}

function Menu({
  name,
  label,
  choices,
  hint,
  selected,
  open,
  onToggle,
}: {
  readonly name: string;
  readonly label: string;
  readonly choices: readonly FilterChoice[];
  readonly hint: string | null;
  readonly selected: string;
  readonly open: boolean;
  readonly onToggle: (open: boolean) => void;
}): ReactNode {
  const chosen = choices.find(
    (choice) => choice.value === selected && choice.value !== "",
  );
  return (
    <details
      className="rz-fmenu"
      open={open}
      onToggle={(event) => onToggle(event.currentTarget.open)}
    >
      <summary className={chosen === undefined ? "fbtn" : "fbtn on"}>
        <span>{chosen?.label ?? label}</span>
        <Chevron />
      </summary>
      <fieldset className="fmenu">
        <legend className="sr-only">{label}</legend>
        {hint === null ? null : <p className="xs subtle l-p6-10-4">{hint}</p>}
        {choices.map((choice) => {
          const on = choice.value === selected;
          return (
            <label key={choice.value} className={on ? "opt on" : "opt"}>
              <input
                className="sr-only"
                type="radio"
                name={name}
                value={choice.value}
                defaultChecked={on}
              />
              <span className="sm">{choice.label}</span>
              {on ? <Check /> : null}
            </label>
          );
        })}
      </fieldset>
    </details>
  );
}

export function DirectoryFilters(props: DirectoryFilterProps) {
  const form = useRef<HTMLFormElement>(null);
  const [open, setOpen] = useState<string | null>(null);
  const menus = filterMenus(props);
  const values: Readonly<Record<string, string>> = {
    practice_area: props.selected.practiceArea ?? "",
    jurisdiction: props.selected.jurisdiction ?? "",
    modality: props.selected.modality ?? "",
    duration:
      props.selected.duration === null ? "" : String(props.selected.duration),
    max_price:
      props.selected.maxPrice === null ? "" : String(props.selected.maxPrice),
  };

  useEffect(() => {
    if (open === null) {
      return;
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpen(null);
      }
    };
    const onPointer = (event: PointerEvent) => {
      const target = event.target;
      if (
        target instanceof Node &&
        !form.current?.querySelector(`[data-menu="${open}"]`)?.contains(target)
      ) {
        setOpen(null);
      }
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onPointer);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onPointer);
    };
  }, [open]);

  // A choice submits at once (DEV-001 release 6, pass 17b2: the Search
  // button is drawn only without script).
  function onChange(event: FormEvent<HTMLFormElement>) {
    if (
      event.target instanceof HTMLInputElement &&
      event.target.type === "radio"
    ) {
      setOpen(null);
      event.currentTarget.requestSubmit();
    }
  }

  // An "Any" choice is no value at all: it is left out of the address.
  // DEV-001 release 6 (pass 17a): the App Router opens the page (AppForm)
  // and the form stays on screen, so a choice left out is enabled again once
  // the address has been read (the same task), to stay choosable.
  function onSubmit(event: FormEvent<HTMLFormElement>) {
    const omitted: HTMLInputElement[] = [];
    for (const input of event.currentTarget.querySelectorAll("input")) {
      if (input.type === "radio" && input.checked && input.value === "") {
        input.disabled = true;
        omitted.push(input);
      }
    }
    queueMicrotask(() => {
      for (const input of omitted) {
        input.disabled = false;
      }
    });
  }

  return (
    <AppForm
      ref={form}
      action="/find-an-attorney"
      onSubmit={onSubmit}
      onChange={onChange}
    >
      <div className="fbar l-mt24-posrelative-z20 rz-fbar">
        <fieldset className="seg rz-seg-radio">
          <legend className="sr-only">Availability</legend>
          {AVAILABILITY.map((choice) => {
            const on = choice.value === props.selected.availability;
            return (
              <label key={choice.value} className={on ? "on" : undefined}>
                <input
                  className="sr-only"
                  type="radio"
                  name="availability"
                  value={choice.value}
                  defaultChecked={on}
                />
                {choice.label}
              </label>
            );
          })}
        </fieldset>
        {menus.map((menu) => (
          <div className="rz-fmenu-wrap" data-menu={menu.name} key={menu.name}>
            <Menu
              {...menu}
              selected={values[menu.name] ?? ""}
              open={open === menu.name}
              onToggle={(next) =>
                setOpen((current) =>
                  next ? menu.name : current === menu.name ? null : current,
                )
              }
            />
          </div>
        ))}
        <noscript>
          <button className="btn btn-ink btn-sm" type="submit">
            Search
          </button>
        </noscript>
      </div>
    </AppForm>
  );
}
