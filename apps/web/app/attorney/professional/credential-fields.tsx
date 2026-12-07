"use client";

// The application's compact credential fields (DEV-001 release 6, pass 17c1;
// the owner's directive of 2026-12-01: a searchable jurisdiction selection
// covering every state, applicable licence-type and insurance-type
// selectors, compact logically grouped fields and formatted money).
//
// Presentation and input only: each field posts exactly the form field the
// claim write has always read (jurisdiction_id, license_type,
// coverage_type, per_occurrence_limit, aggregate_limit), and the server reads
// and checks every value again as before.
// - JurisdictionPicker: a combobox over every jurisdiction record Rosuno
//   holds, whatever its lifecycle (a licence is recorded independently of the
//   marketplace): type to filter, arrow keys and Enter (or a click) to choose;
//   the chosen jurisdiction's id is posted as jurisdiction_id. A note is shown
//   only where it matters (Rosuno's waitlist there, or Rosuno paused there).
// - TypeChoiceField: the active options staff configured, with "Other
//   (describe)" keeping today's free text; without options, the free text
//   alone. The one value posted is the option chosen or the text typed.
// - MoneyField: an amount in the chosen currency (named in its label),
//   shown with digit grouping once typed (the server accepts the grouping).
// No inline style is written; nothing is stored.

import { useId, useMemo, useRef, useState, type KeyboardEvent } from "react";

import type { Option } from "../../../src/application/attorney-professional.ts";
import {
  SelectField,
  TextField,
} from "../../../src/presentation/design-system.tsx";

export type JurisdictionNote = "waitlist" | "paused";

const NOTE_TEXT: Readonly<Record<JurisdictionNote, string>> = Object.freeze({
  waitlist:
    "Rosuno isn't open here yet. Your licence is recorded and checked now; you can be listed here once it opens.",
  paused:
    "Rosuno is paused here. Your licence is recorded and checked; you aren't listed here while it's paused.",
});

export function JurisdictionPicker({
  id,
  options,
  defaultValue = "",
  notes = {},
  errors,
  label = "Jurisdiction",
}: {
  readonly id: string;
  readonly options: readonly Option[];
  readonly defaultValue?: string;
  readonly notes?: Readonly<Record<string, JurisdictionNote>>;
  readonly errors?: readonly string[];
  readonly label?: string;
}) {
  const listId = useId();
  const [chosen, setChosen] = useState(defaultValue);
  const chosenLabel =
    options.find((option) => option.value === chosen)?.label ?? "";
  const [query, setQuery] = useState(chosenLabel);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q === "" || q === chosenLabel.toLowerCase()
      ? options
      : options.filter((option) => option.label.toLowerCase().includes(q));
  }, [options, query, chosenLabel]);
  const choose = (option: Option) => {
    setChosen(option.value);
    setQuery(option.label);
    setOpen(false);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setOpen(true);
      setActive((index) => Math.min(index + 1, Math.max(shown.length - 1, 0)));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActive((index) => Math.max(index - 1, 0));
    } else if (event.key === "Enter" && open) {
      event.preventDefault();
      const option = shown[active];
      if (option !== undefined) {
        choose(option);
      }
    } else if (event.key === "Escape") {
      setOpen(false);
      setQuery(chosenLabel);
    }
  };
  const note = notes[chosen];
  const errorList = errors ?? [];
  return (
    <div className="fld rz-jpick">
      <label htmlFor={id}>{label}</label>
      <div className="rz-jpick__box">
        <input
          ref={input}
          id={id}
          className={errorList.length > 0 ? "inp bad" : "inp"}
          type="text"
          role="combobox"
          autoComplete="off"
          aria-autocomplete="list"
          aria-expanded={open}
          aria-controls={listId}
          aria-invalid={errorList.length > 0 ? true : undefined}
          aria-activedescendant={
            open && shown[active] !== undefined
              ? `${listId}-${shown[active].value}`
              : undefined
          }
          placeholder="Search states"
          value={query}
          onFocus={() => setOpen(true)}
          onBlur={() => {
            setOpen(false);
            setQuery(chosenLabel);
          }}
          onChange={(event) => {
            setQuery(event.currentTarget.value);
            setActive(0);
            setOpen(true);
          }}
          onKeyDown={onKeyDown}
        />
        <input type="hidden" name="jurisdiction_id" value={chosen} />
        {open ? (
          <ul className="rz-jpick__list" id={listId} role="listbox">
            {shown.length === 0 ? (
              <li className="rz-jpick__none xs subtle">No matches.</li>
            ) : (
              shown.map((option, index) => (
                <li
                  key={option.value}
                  id={`${listId}-${option.value}`}
                  role="option"
                  aria-selected={option.value === chosen}
                  className={index === active ? "is-active" : undefined}
                  onMouseDown={(event) => {
                    event.preventDefault();
                    choose(option);
                  }}
                >
                  {option.label}
                </li>
              ))
            )}
          </ul>
        ) : null}
      </div>
      {note === undefined ? null : (
        <p className="hint rz-jpick__note">{NOTE_TEXT[note]}</p>
      )}
      {errorList.length === 0 ? null : (
        <ul className="rz-errors">
          {errorList.map((message) => (
            <li className="err" key={message}>
              {message}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

const OTHER = "__other__";

export function TypeChoiceField({
  id,
  name,
  label,
  options,
  defaultValue = "",
  errors,
  otherLabel,
}: {
  readonly id: string;
  readonly name: "license_type" | "coverage_type";
  readonly label: string;
  readonly options: readonly string[];
  readonly defaultValue?: string;
  readonly errors?: readonly string[];
  readonly otherLabel: string;
}) {
  const known = defaultValue === "" || options.includes(defaultValue);
  const [choice, setChoice] = useState(
    defaultValue === "" ? "" : known ? defaultValue : OTHER,
  );
  const [other, setOther] = useState(known ? "" : defaultValue);
  if (options.length === 0) {
    return (
      <TextField
        id={id}
        name={name}
        label={`${label} (optional)`}
        defaultValue={defaultValue}
        maxLength={80}
        errors={errors}
      />
    );
  }
  return (
    <>
      <SelectField
        id={id}
        label={`${label} (optional)`}
        value={choice}
        onChange={(event) => setChoice(event.currentTarget.value)}
        errors={choice === OTHER ? undefined : errors}
      >
        <option value="">Not stated</option>
        {options.map((option) => (
          <option key={option} value={option}>
            {option}
          </option>
        ))}
        <option value={OTHER}>Other (describe)</option>
      </SelectField>
      {choice === OTHER ? (
        <TextField
          id={`${id}-other`}
          label={otherLabel}
          value={other}
          onChange={(event) => setOther(event.currentTarget.value)}
          maxLength={80}
          errors={errors}
        />
      ) : null}
      <input
        type="hidden"
        name={name}
        value={choice === OTHER ? other.trim() : choice}
      />
    </>
  );
}

// Digit grouping of a typed amount, kept as typed when it isn't one.
function grouped(text: string): string {
  const plain = text.trim().replace(/[ ,  ]/g, "");
  const match = /^(\d{1,13})(?:\.(\d{0,2}))?$/.exec(plain);
  if (match === null) {
    return text;
  }
  const whole = Number(match[1]).toLocaleString("en-US");
  return match[2] === undefined ? whole : `${whole}.${match[2]}`;
}

export function MoneyField({
  id,
  name,
  label,
  currency,
  defaultValue = "",
  errors,
}: {
  readonly id: string;
  readonly name: "per_occurrence_limit" | "aggregate_limit";
  readonly label: string;
  readonly currency: string;
  readonly defaultValue?: string;
  readonly errors?: readonly string[];
}) {
  const [value, setValue] = useState(grouped(defaultValue));
  return (
    <TextField
      id={id}
      name={name}
      label={currency === "" ? label : `${label} (${currency})`}
      inputMode="decimal"
      value={value}
      onChange={(event) => setValue(event.currentTarget.value)}
      onBlur={() => setValue(grouped(value))}
      placeholder="1,000,000"
      errors={errors}
    />
  );
}
