"use client";

// The structured policy settings editor (DEV-001 release 4, pass 15b; UX
// plan package 4; HOSTED-UX-AUDIT S3).
//
// One control per setting the database's validator checks for the policy
// type and scope (policy-parameter-schemas.ts): amounts in the currency's
// own units (stored in minor units, converted with exact string
// arithmetic), percentages for basis points, durations with their unit,
// "No minimum" and the like as explicit choices, lists as tokens, and the
// notification types, the steps and the rounding as choices from
// the validator's own vocabulary. Nothing starts filled in: every choice
// starts unchosen ("Choose…"), an optional setting starts "Not set" (which
// is not 0), and no wording, amount or list is suggested.
//
// The editor writes the canonical settings object to the one hidden
// "parameters" field the existing form always posted, so the server action,
// its checks and the database's write are unchanged. Settings the
// descriptor does not describe are kept exactly as they were. The settings
// as JSON stay reachable only under Technical details › Advanced. A typed
// entry that cannot be stored as typed blocks saving until it is fixed;
// anything else may be saved as a draft, with the list of what is not ready
// for approval (the database checks again at approval).

import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";

import {
  basisPointsFromPercent,
  currencyDigits,
  DURATION_UNITS,
  durationOf,
  isPlainRecord,
  jsonCopy,
  majorFromMinor,
  minorFromMajor,
  otherKeys,
  parameterProblems,
  parameterSchemaOf,
  percentFromBasisPoints,
  REQUEST_KEY,
  REQUEST_LIMITS,
  schedulingPolicyWarnings,
  secondsFrom,
  QUARTER_HOURS,
  spansOf,
  valueAt,
  WEEKDAY_KEYS,
  weeklyWithDay,
  wholeFromText,
  type DurationUnit,
  type FieldNode,
  type Parsed,
  type Path,
  type Problem,
  type Span,
} from "../../../src/application/policy-parameter-schemas.ts";
import {
  codeFromName,
  humanizeCode,
} from "../../../src/presentation/code-labels.ts";
import {
  Alert,
  Button,
  Icon,
} from "../../../src/presentation/design-system.tsx";
import {
  amountText,
  areaName,
  notificationLabel,
} from "../../../src/presentation/policy-parameter-summary.ts";

export type CatalogArea = { readonly code: string; readonly name: string };

type Value = Record<string, unknown>;

type Editor = {
  readonly root: Value;
  readonly idPrefix: string;
  readonly update: (path: Path, next: unknown) => void;
  readonly report: (key: string, message: string | null) => void;
  readonly inputErrors: Readonly<Record<string, string>>;
  readonly problems: readonly Problem[];
  readonly areas: readonly CatalogArea[] | null;
};

const EditorContext = createContext<Editor | null>(null);

function useEditor(): Editor {
  const editor = useContext(EditorContext);
  if (editor === null) {
    throw new Error("outside the parameter editor");
  }
  return editor;
}

// The marker for "remove this key".
const REMOVE = Symbol("remove");

function keyOf(path: Path): string {
  return path.join("/");
}

function setIn(value: unknown, path: Path, next: unknown): unknown {
  if (path.length === 0) {
    return next;
  }
  const [head, ...rest] = path;
  if (Array.isArray(value)) {
    const copy = [...value];
    const index = Number(head);
    if (rest.length === 0 && next === REMOVE) {
      copy.splice(index, 1);
    } else {
      copy[index] = setIn(copy[index], rest, next);
    }
    return copy;
  }
  const record: Value = isPlainRecord(value) ? { ...value } : {};
  if (rest.length === 0 && next === REMOVE) {
    delete record[head];
  } else {
    record[head] = setIn(record[head], rest, next);
  }
  return record;
}

function has(record: unknown, key: string): boolean {
  return (
    isPlainRecord(record) && Object.prototype.hasOwnProperty.call(record, key)
  );
}

// The fresh settings of a new version: only the fixed format markers.
function startingValue(typeCode: string, jurisdictionScoped: boolean): Value {
  const schema = parameterSchemaOf(typeCode, jurisdictionScoped);
  const value: Value = {};
  if (schema === null) {
    return value;
  }
  if (schema.fields[0]?.kind === "requests") {
    value.schema = "rosuno.practice_area_request.v1";
    return value;
  }
  for (const node of schema.fields) {
    if (node.kind === "constant") {
      value[node.key] = node.value;
    }
  }
  return value;
}

function problemsAt(problems: readonly Problem[], path: Path): string[] {
  const key = keyOf(path);
  return problems
    .filter((p) => p.kind !== "missing" && keyOf(p.path) === key)
    .map((p) => p.message.replace(/^.*?: /, ""))
    .map((m) => m.charAt(0).toUpperCase() + m.slice(1))
    .map((m) => (m.endsWith(".") ? m : `${m}.`));
}

// ---------------------------------------------------------------------------
// Field frame and inputs (the design system's field classes)
// ---------------------------------------------------------------------------

function Messages({
  id,
  messages,
}: {
  readonly id: string;
  readonly messages: readonly string[];
}) {
  return messages.length === 0 ? null : (
    <ul className="rz-errors" id={`${id}-errors`}>
      {messages.map((message, index) => (
        <li className="err" key={index}>
          <Icon name="error" />
          <span>{message}</span>
        </li>
      ))}
    </ul>
  );
}

function Frame({
  id,
  label,
  hint,
  messages,
  children,
  group = false,
}: {
  readonly id: string;
  readonly label: ReactNode;
  readonly hint?: ReactNode;
  readonly messages: readonly string[];
  readonly children: ReactNode;
  readonly group?: boolean;
}) {
  if (group) {
    return (
      <fieldset className="fld rz-fieldset st-pe-field" id={id}>
        <legend className="fl">{label}</legend>
        {hint === undefined ? null : <p className="hint">{hint}</p>}
        {children}
        <Messages id={id} messages={messages} />
      </fieldset>
    );
  }
  return (
    <div className="fld st-pe-field">
      <label htmlFor={id}>{label}</label>
      {hint === undefined ? null : (
        <p className="hint" id={`${id}-hint`}>
          {hint}
        </p>
      )}
      {children}
      <Messages id={id} messages={messages} />
    </div>
  );
}

function TextInput({
  id,
  value,
  onChange,
  bad,
  prefix,
  suffix,
  placeholder,
  disabled = false,
  inputMode = "decimal",
  wide = false,
}: {
  readonly id: string;
  readonly value: string;
  readonly onChange: (text: string) => void;
  readonly bad: boolean;
  readonly prefix?: string;
  readonly suffix?: string;
  readonly placeholder?: string;
  readonly disabled?: boolean;
  readonly inputMode?: "decimal" | "numeric" | "text";
  readonly wide?: boolean;
}) {
  return (
    <span className={wide ? "st-pe-input wide" : "st-pe-input"}>
      {prefix === undefined ? null : (
        <span className="st-pe-affix">{prefix}</span>
      )}
      <input
        id={id}
        className={bad ? "inp bad" : "inp"}
        type="text"
        inputMode={inputMode}
        autoComplete="off"
        value={value}
        placeholder={placeholder}
        disabled={disabled}
        aria-invalid={bad ? true : undefined}
        aria-describedby={bad ? `${id}-errors` : undefined}
        onChange={(event) => onChange(event.currentTarget.value)}
      />
      {suffix === undefined ? null : (
        <span className="st-pe-affix">{suffix}</span>
      )}
    </span>
  );
}

// Two or more radio choices in a row.
function Radios({
  name,
  options,
  value,
  onChange,
}: {
  readonly name: string;
  readonly options: readonly {
    readonly value: string;
    readonly label: string;
  }[];
  readonly value: string | null;
  readonly onChange: (value: string) => void;
}) {
  return (
    <div className="st-pe-radios">
      {options.map((option) => (
        <label key={option.value} className="check rz-choice">
          <input
            type="radio"
            name={name}
            checked={value === option.value}
            onChange={() => onChange(option.value)}
          />
          <span>{option.label}</span>
        </label>
      ))}
    </div>
  );
}

// The local text of a numeric entry: what was typed, parsed on each change;
// an entry that cannot be stored as typed is reported to the editor (which
// blocks saving) and leaves the setting unset.
function useEntry(
  path: Path,
  initial: string,
  parse: (text: string) => Parsed,
  onValue: (value: number | typeof REMOVE) => void,
  reparse: unknown,
): [string, (text: string) => void, string | null] {
  const editor = useEditor();
  const [text, setText] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const key = keyOf(path);
  const commit = (next: string) => {
    if (next.trim() === "") {
      setError(null);
      editor.report(key, null);
      onValue(REMOVE);
      return;
    }
    const parsed = parse(next);
    if (parsed.ok) {
      setError(null);
      editor.report(key, null);
      onValue(parsed.value);
    } else {
      setError(parsed.message);
      editor.report(key, parsed.message);
      onValue(REMOVE);
    }
  };
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    commit(text);
    // Only a change of what the entry is read against (the currency) reads
    // the typed text again.
  }, [reparse]);
  // An entry that goes away takes its problem with it.
  useEffect(() => () => editor.report(key, null), [key]);
  return [
    text,
    (next: string) => {
      setText(next);
      commit(next);
    },
    error,
  ];
}

// ---------------------------------------------------------------------------
// One control per kind of setting
// ---------------------------------------------------------------------------

type NodeProps<K extends FieldNode["kind"]> = {
  readonly node: Extract<FieldNode, { readonly kind: K }>;
  readonly path: Path;
  readonly container: Value;
};

// "Not set", a value, or the explicit null of a nullable setting.
function NullableChoice({
  id,
  label,
  hint,
  nullLabel,
  present,
  isNull,
  onNull,
  onValue,
  messages,
  children,
}: {
  readonly id: string;
  readonly label: string;
  readonly hint?: string;
  readonly nullLabel: string;
  readonly present: boolean;
  readonly isNull: boolean;
  readonly onNull: () => void;
  readonly onValue: () => void;
  readonly messages: readonly string[];
  readonly children: ReactNode;
}) {
  const [mode, setMode] = useState<"none" | "value" | null>(
    !present ? null : isNull ? "none" : "value",
  );
  return (
    <Frame id={id} label={label} hint={hint} messages={messages} group>
      <Radios
        name={`${id}-mode`}
        options={[
          { value: "none", label: nullLabel },
          { value: "value", label: "Set a value" },
        ]}
        value={mode}
        onChange={(next) => {
          setMode(next as "none" | "value");
          if (next === "none") {
            onNull();
          } else {
            onValue();
          }
        }}
      />
      {mode === "value" ? <div className="st-pe-sub">{children}</div> : null}
    </Frame>
  );
}

function wholeHint(node: Extract<FieldNode, { kind: "integer" }>): string {
  const optional =
    node.presence === "optional" ? " Leave empty for Not set." : "";
  const unit =
    node.unit === "count"
      ? ""
      : node.unit === "characters"
        ? " characters"
        : ` ${node.unit}`;
  return node.max >= Number.MAX_SAFE_INTEGER
    ? `At least ${node.min.toLocaleString("en-US")}${
        node.min === 1 ? unit.replace(/s$/, "") : unit
      }.${optional}`
    : `${node.min.toLocaleString("en-US")} to ${node.max.toLocaleString("en-US")}${unit}.${optional}`;
}

function durationHint(node: Extract<FieldNode, { kind: "integer" }>): string {
  const optional =
    node.presence === "optional" ? " Leave empty for Not set." : "";
  const words = (seconds: number) => {
    const { amount, unit } = durationOf(seconds);
    return seconds === 0
      ? "0 seconds"
      : `${amount.toLocaleString("en-US")} ${amount === 1 ? unit.slice(0, -1) : unit}`;
  };
  return `From ${words(node.min)} to ${words(node.max)}.${optional}`;
}

function DurationEntry({
  id,
  path,
  stored,
  onValue,
  bad,
  placeholder,
}: {
  readonly id: string;
  readonly path: Path;
  readonly stored: unknown;
  readonly onValue: (value: number | typeof REMOVE) => void;
  readonly bad: boolean;
  readonly placeholder?: string;
}) {
  const start =
    typeof stored === "number" && Number.isSafeInteger(stored) && stored >= 0
      ? durationOf(stored)
      : null;
  const [unit, setUnit] = useState<DurationUnit>(start?.unit ?? "minutes");
  const [text, setText, error] = useEntry(
    path,
    start === null
      ? stored === undefined
        ? ""
        : String(stored)
      : String(start.amount),
    (t) => secondsFrom(t, unit),
    onValue,
    unit,
  );
  return (
    <>
      <span className="st-pe-dur">
        <TextInput
          id={id}
          value={text}
          onChange={setText}
          bad={bad || error !== null}
          inputMode="numeric"
          placeholder={placeholder}
        />
        <select
          className="selx"
          aria-label="Unit"
          value={unit}
          onChange={(event) =>
            setUnit(event.currentTarget.value as DurationUnit)
          }
        >
          {DURATION_UNITS.map((u) => (
            <option key={u} value={u}>
              {u}
            </option>
          ))}
        </select>
      </span>
      {error === null ? null : <Messages id={id} messages={[error]} />}
    </>
  );
}

function IntegerControl({ node, path, container }: NodeProps<"integer">) {
  const editor = useEditor();
  const here = [...path, node.key];
  const id = `${editor.idPrefix}-${keyOf(here)}`;
  const present = has(container, node.key);
  const stored = container[node.key];
  const messages = problemsAt(editor.problems, here);
  const set = (v: number | typeof REMOVE) => editor.update(here, v);
  const seconds = node.unit === "seconds";
  if (node.choices !== undefined) {
    // DEV-001 release 6 staging fixes (P4): a setting with a fixed set of
    // values is a choice ("Not set" when optional).
    const known = node.choices.includes(stored as number);
    return (
      <Frame
        id={`${id}-v`}
        label={node.label}
        hint={node.hint}
        messages={messages}
      >
        <select
          id={`${id}-v`}
          className={messages.length > 0 ? "selx bad" : "selx"}
          value={present && typeof stored === "number" ? String(stored) : ""}
          onChange={(event) =>
            set(
              event.currentTarget.value === ""
                ? REMOVE
                : Number(event.currentTarget.value),
            )
          }
        >
          <option value="">
            {node.presence === "optional" ? "Not set" : "Choose…"}
          </option>
          {node.choices.map((choice) => (
            <option key={choice} value={String(choice)}>
              {`${choice} ${node.unit}`}
            </option>
          ))}
          {present && typeof stored === "number" && !known ? (
            <option value={String(stored)}>{`${stored} (not accepted)`}</option>
          ) : null}
        </select>
      </Frame>
    );
  }
  const entry = (bad: boolean) =>
    seconds ? (
      <DurationEntry
        id={`${id}-v`}
        path={here}
        stored={stored === null ? undefined : stored}
        onValue={set}
        bad={bad}
        placeholder={node.presence === "optional" ? "Not set" : undefined}
      />
    ) : (
      <PlainWhole
        id={`${id}-v`}
        path={here}
        stored={stored === null ? undefined : stored}
        onValue={set}
        bad={bad}
        suffix={node.unit === "count" ? undefined : node.unit}
        placeholder={node.presence === "optional" ? "Not set" : undefined}
      />
    );
  if (node.presence === "nullable") {
    return (
      <NullableChoice
        id={id}
        label={node.label}
        hint={seconds ? durationHint(node) : wholeHint(node)}
        nullLabel={node.nullLabel ?? "None"}
        present={present}
        isNull={stored === null}
        onNull={() => editor.update(here, null)}
        onValue={() => editor.update(here, REMOVE)}
        messages={messages}
      >
        {entry(messages.length > 0)}
      </NullableChoice>
    );
  }
  return (
    <Frame
      id={`${id}-v`}
      label={node.label}
      hint={seconds ? durationHint(node) : wholeHint(node)}
      messages={messages}
    >
      {entry(messages.length > 0)}
    </Frame>
  );
}

function PlainWhole({
  id,
  path,
  stored,
  onValue,
  bad,
  suffix,
  placeholder,
}: {
  readonly id: string;
  readonly path: Path;
  readonly stored: unknown;
  readonly onValue: (value: number | typeof REMOVE) => void;
  readonly bad: boolean;
  readonly suffix?: string;
  readonly placeholder?: string;
}) {
  const [text, setText, error] = useEntry(
    path,
    stored === undefined ? "" : String(stored),
    wholeFromText,
    onValue,
    null,
  );
  return (
    <>
      <TextInput
        id={id}
        value={text}
        onChange={setText}
        bad={bad || error !== null}
        inputMode="numeric"
        suffix={suffix}
        placeholder={placeholder}
      />
      {error === null ? null : <Messages id={id} messages={[error]} />}
    </>
  );
}

function MoneyEntry({
  id,
  path,
  stored,
  currency,
  onValue,
  bad,
}: {
  readonly id: string;
  readonly path: Path;
  readonly stored: unknown;
  readonly currency: unknown;
  readonly onValue: (value: number | typeof REMOVE) => void;
  readonly bad: boolean;
}) {
  const digits = currencyDigits(currency);
  const [text, setText, error] = useEntry(
    path,
    typeof stored === "number"
      ? digits === null
        ? String(stored)
        : majorFromMinor(stored, digits)
      : "",
    (t) =>
      digits === null
        ? { ok: false, message: "Choose the currency first." }
        : minorFromMajor(t, digits),
    onValue,
    digits,
  );
  return (
    <>
      <TextInput
        id={id}
        value={text}
        onChange={setText}
        bad={bad || error !== null}
        prefix={
          typeof currency === "string" && digits !== null ? currency : undefined
        }
        placeholder={digits === null ? "Choose the currency first" : undefined}
        disabled={digits === null && text === ""}
      />
      {error === null ? null : <Messages id={id} messages={[error]} />}
    </>
  );
}

function MoneyControl({ node, path, container }: NodeProps<"money">) {
  const editor = useEditor();
  const here = [...path, node.key];
  const id = `${editor.idPrefix}-${keyOf(here)}`;
  const present = has(container, node.key);
  const stored = container[node.key];
  const currency = valueAt(editor.root, node.currency);
  const messages = problemsAt(editor.problems, here);
  // The entry shows its currency; before one is chosen it says so.
  const hint =
    currencyDigits(currency) === null
      ? "Choose the currency first."
      : undefined;
  const entry = (
    <MoneyEntry
      id={`${id}-v`}
      path={here}
      stored={stored}
      currency={currency}
      onValue={(v) => editor.update(here, v)}
      bad={messages.length > 0}
    />
  );
  if (node.presence === "nullable") {
    return (
      <NullableChoice
        id={id}
        label={node.label}
        hint={hint}
        nullLabel={node.nullLabel ?? "None"}
        present={present}
        isNull={stored === null}
        onNull={() => editor.update(here, null)}
        onValue={() => editor.update(here, REMOVE)}
        messages={messages}
      >
        {entry}
      </NullableChoice>
    );
  }
  return (
    <Frame id={`${id}-v`} label={node.label} hint={hint} messages={messages}>
      {entry}
    </Frame>
  );
}

function PercentControl({ node, path, container }: NodeProps<"percent">) {
  const editor = useEditor();
  const here = [...path, node.key];
  const id = `${editor.idPrefix}-${keyOf(here)}`;
  const stored = container[node.key];
  const messages = problemsAt(editor.problems, here);
  const [text, setText, error] = useEntry(
    here,
    typeof stored === "number" ? percentFromBasisPoints(stored) : "",
    basisPointsFromPercent,
    (v) => editor.update(here, v),
    null,
  );
  return (
    <Frame
      id={id}
      label={node.label}
      hint="0 to 100, up to two decimal places."
      messages={error === null ? messages : [error]}
    >
      <TextInput
        id={id}
        value={text}
        onChange={setText}
        bad={messages.length > 0 || error !== null}
        suffix="%"
      />
    </Frame>
  );
}

function BooleanControl({ node, path, container }: NodeProps<"boolean">) {
  const editor = useEditor();
  const here = [...path, node.key];
  const id = `${editor.idPrefix}-${keyOf(here)}`;
  const stored = container[node.key];
  return (
    <Frame
      id={id}
      label={node.label}
      messages={problemsAt(editor.problems, here)}
      group
    >
      <Radios
        name={id}
        options={[
          { value: "yes", label: node.yes },
          { value: "no", label: node.no },
        ]}
        value={stored === true ? "yes" : stored === false ? "no" : null}
        onChange={(next) => editor.update(here, next === "yes")}
      />
    </Frame>
  );
}

function SelectControl({ node, path, container }: NodeProps<"select">) {
  const editor = useEditor();
  const here = [...path, node.key];
  const id = `${editor.idPrefix}-${keyOf(here)}`;
  const stored = container[node.key];
  const known = node.options.some((option) => option.value === stored);
  const messages = problemsAt(editor.problems, here);
  return (
    <Frame id={id} label={node.label} messages={messages}>
      <select
        id={id}
        className={messages.length > 0 ? "selx bad" : "selx"}
        value={typeof stored === "string" ? stored : ""}
        onChange={(event) =>
          editor.update(
            here,
            event.currentTarget.value === ""
              ? REMOVE
              : event.currentTarget.value,
          )
        }
      >
        <option value="">Choose…</option>
        {node.options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
        {typeof stored === "string" && !known ? (
          <option
            value={stored}
          >{`${humanizeCode(stored)} (not accepted)`}</option>
        ) : null}
      </select>
    </Frame>
  );
}

// The currencies the runtime knows, read in the browser after the first
// render (so the server's and the browser's first renders agree).
function useCurrencies(): readonly string[] {
  const [codes, setCodes] = useState<readonly string[]>([]);
  useEffect(() => {
    try {
      const supported = (
        Intl as unknown as { supportedValuesOf?: (key: string) => string[] }
      ).supportedValuesOf?.("currency");
      if (Array.isArray(supported)) {
        setCodes(supported.filter((code) => /^[A-Z]{3}$/.test(code)));
      }
    } catch {
      // Only the stored code is offered.
    }
  }, []);
  return codes;
}

function currencyName(code: string, names: Intl.DisplayNames | null): string {
  try {
    const name = names?.of(code);
    return name !== undefined && name !== code ? `${code} — ${name}` : code;
  } catch {
    return code;
  }
}

function CurrencySelect({
  id,
  stored,
  onChange,
  bad,
}: {
  readonly id: string;
  readonly stored: unknown;
  readonly onChange: (code: string | typeof REMOVE) => void;
  readonly bad: boolean;
}) {
  const codes = useCurrencies();
  const names = useMemo(() => {
    try {
      return codes.length === 0
        ? null
        : new Intl.DisplayNames(["en"], { type: "currency" });
    } catch {
      return null;
    }
  }, [codes]);
  const current = typeof stored === "string" ? stored : "";
  const all =
    current !== "" && !codes.includes(current) ? [current, ...codes] : codes;
  return (
    <select
      id={id}
      className={bad ? "selx bad" : "selx"}
      value={current}
      onChange={(event) =>
        onChange(
          event.currentTarget.value === "" ? REMOVE : event.currentTarget.value,
        )
      }
    >
      <option value="">Choose…</option>
      {all.map((code) => (
        <option key={code} value={code}>
          {currencyName(code, names)}
        </option>
      ))}
    </select>
  );
}

function CurrencyControl({ node, path, container }: NodeProps<"currency">) {
  const editor = useEditor();
  const here = [...path, node.key];
  const id = `${editor.idPrefix}-${keyOf(here)}`;
  const stored = container[node.key];
  const messages = problemsAt(editor.problems, here);
  const select = (
    <CurrencySelect
      id={`${id}-v`}
      stored={stored}
      onChange={(code) => editor.update(here, code)}
      bad={messages.length > 0}
    />
  );
  if (node.presence === "nullable") {
    return (
      <NullableChoice
        id={id}
        label={node.label}
        nullLabel={node.nullLabel ?? "None"}
        present={has(container, node.key)}
        isNull={stored === null}
        onNull={() => editor.update(here, null)}
        onValue={() => editor.update(here, REMOVE)}
        messages={messages}
      >
        {select}
      </NullableChoice>
    );
  }
  return (
    <Frame
      id={`${id}-v`}
      label={node.label}
      hint="Amounts below are entered in this currency's own units."
      messages={messages}
    >
      {select}
    </Frame>
  );
}

function TextControl({ node, path, container }: NodeProps<"text">) {
  const editor = useEditor();
  const here = [...path, node.key];
  const id = `${editor.idPrefix}-${keyOf(here)}`;
  const stored = container[node.key];
  const messages = problemsAt(editor.problems, here);
  return (
    <NullableChoice
      id={id}
      label={node.label}
      hint={`Up to ${node.max.toLocaleString("en-US")} characters. Final wording is the owner's or counsel's.`}
      nullLabel={node.nullLabel ?? "None"}
      present={has(container, node.key)}
      isNull={stored === null}
      onNull={() => editor.update(here, null)}
      onValue={() => editor.update(here, REMOVE)}
      messages={messages}
    >
      <textarea
        id={`${id}-v`}
        aria-label={node.label}
        className={messages.length > 0 ? "ta bad" : "ta"}
        rows={3}
        maxLength={node.max * 2}
        value={typeof stored === "string" ? stored : ""}
        onChange={(event) =>
          editor.update(
            here,
            event.currentTarget.value === ""
              ? REMOVE
              : event.currentTarget.value,
          )
        }
      />
    </NullableChoice>
  );
}

// A token list: codes made from names, raw statuses or numbers.
function Tokens({
  id,
  label,
  hint,
  tokens,
  addLabel,
  inputLabel,
  onAdd,
  onRemove,
  messages,
  inputMode = "text",
  suffix,
}: {
  readonly id: string;
  readonly label: string;
  readonly hint?: string;
  readonly tokens: readonly {
    readonly key: string;
    readonly text: string;
    readonly sub?: string;
  }[];
  readonly addLabel: string;
  readonly inputLabel: string;
  // Answers an error message, or null when the entry was added.
  readonly onAdd: (text: string) => string | null;
  readonly onRemove: (index: number) => void;
  readonly messages: readonly string[];
  readonly inputMode?: "text" | "numeric";
  readonly suffix?: string;
}) {
  const [draft, setDraft] = useState("");
  const [error, setError] = useState<string | null>(null);
  const add = () => {
    if (draft.trim() === "") {
      return;
    }
    const refused = onAdd(draft);
    setError(refused);
    if (refused === null) {
      setDraft("");
    }
  };
  return (
    <Frame
      id={id}
      label={label}
      hint={hint}
      messages={error === null ? messages : [error, ...messages]}
      group
    >
      {tokens.length === 0 ? (
        <p className="st-pe-empty">None yet.</p>
      ) : (
        <ul className="st-pe-tokens">
          {tokens.map((token, index) => (
            <li key={`${token.key}-${index}`} className="st-pe-token">
              <span>
                {token.text}
                {token.sub === undefined ? null : (
                  <span className="st-pe-tsub">{token.sub}</span>
                )}
              </span>
              <button
                type="button"
                className="st-pe-x"
                aria-label={`Remove ${token.text}`}
                onClick={() => onRemove(index)}
              >
                ×
              </button>
            </li>
          ))}
        </ul>
      )}
      <span className="st-pe-add">
        <TextInput
          id={`${id}-new`}
          value={draft}
          onChange={setDraft}
          bad={error !== null}
          inputMode={inputMode}
          suffix={suffix}
          placeholder={inputLabel}
          wide
        />
        <Button variant="secondary" onClick={add}>
          {addLabel}
        </Button>
      </span>
    </Frame>
  );
}

function listOf(value: unknown): readonly unknown[] {
  return Array.isArray(value) ? value : [];
}

function CodesControl({ node, path, container }: NodeProps<"codes">) {
  const editor = useEditor();
  const here = [...path, node.key];
  const id = `${editor.idPrefix}-${keyOf(here)}`;
  const list = listOf(container[node.key]);
  return (
    <Tokens
      id={id}
      label={node.label}
      hint={`Type each ${node.itemLabel} as you want staff to read it; its code is made from the words (shown under it).`}
      tokens={list.map((code) => ({
        key: String(code),
        text:
          typeof code === "string" ? humanizeCode(code) : JSON.stringify(code),
        sub: typeof code === "string" ? code : undefined,
      }))}
      addLabel="Add"
      inputLabel={`A ${node.itemLabel}`}
      onAdd={(text) => {
        const code = codeFromName(text, "lower", node.maxLength - 1);
        if (!node.pattern.test(code)) {
          return "Use words that start with a letter (at least two letters or digits).";
        }
        if (list.includes(code)) {
          return "This one is already listed.";
        }
        if (node.maxItems !== null && list.length >= node.maxItems) {
          return `At most ${node.maxItems} entries.`;
        }
        editor.update(here, [...list, code]);
        return null;
      }}
      onRemove={(index) => {
        const next = list.filter((_, i) => i !== index);
        editor.update(
          here,
          next.length === 0 && node.presence === "optional" ? REMOVE : next,
        );
      }}
      messages={problemsAt(editor.problems, here)}
    />
  );
}

function StatusesControl({ node, path, container }: NodeProps<"statuses">) {
  const editor = useEditor();
  const here = [...path, node.key];
  const id = `${editor.idPrefix}-${keyOf(here)}`;
  const list = listOf(container[node.key]);
  return (
    <Tokens
      id={id}
      label={node.label}
      hint={
        node.minItems > 0
          ? "Exactly as the verification source reports it. At least one."
          : "Exactly as the verification source reports it. May be left empty."
      }
      tokens={list.map((status) => ({
        key: String(status),
        text:
          typeof status === "string" ? `“${status}”` : JSON.stringify(status),
      }))}
      addLabel="Add"
      inputLabel={`A ${node.itemLabel}`}
      onAdd={(text) => {
        const status = text.trim();
        if (status === "") {
          return "Type the status.";
        }
        if (list.includes(status)) {
          return "This one is already listed.";
        }
        editor.update(here, [...list, status]);
        return null;
      }}
      onRemove={(index) =>
        editor.update(
          here,
          list.filter((_, i) => i !== index),
        )
      }
      messages={problemsAt(editor.problems, here)}
    />
  );
}

function NumbersControl({ node, path, container }: NodeProps<"numbers">) {
  const editor = useEditor();
  const here = [...path, node.key];
  const id = `${editor.idPrefix}-${keyOf(here)}`;
  const list = listOf(container[node.key]);
  return (
    <Tokens
      id={id}
      label={node.label}
      hint={`${node.hint === undefined ? "" : `${node.hint} `}Each ${node.itemMin} to ${node.itemMax.toLocaleString("en-US")} ${node.unit}. ${
        node.presence === "optional"
          ? `Up to ${node.maxItems ?? "any number"}; none listed is Not set.`
          : "At least one."
      }`}
      tokens={list.map((n) => ({
        key: String(n),
        text:
          typeof n === "number"
            ? `${n.toLocaleString("en-US")} ${node.unit}`
            : JSON.stringify(n),
      }))}
      addLabel="Add"
      inputLabel={`A ${node.itemLabel}`}
      inputMode="numeric"
      suffix={node.unit}
      onAdd={(text) => {
        const parsed = wholeFromText(text);
        if (!parsed.ok) {
          return parsed.message;
        }
        if (parsed.value < node.itemMin || parsed.value > node.itemMax) {
          return `Each must be ${node.itemMin} to ${node.itemMax.toLocaleString("en-US")} ${node.unit}.`;
        }
        if (list.includes(parsed.value)) {
          return "This one is already listed.";
        }
        editor.update(
          here,
          [...list, parsed.value].sort((a, b) =>
            typeof a === "number" && typeof b === "number" ? a - b : 0,
          ),
        );
        return null;
      }}
      onRemove={(index) => {
        const next = list.filter((_, i) => i !== index);
        editor.update(
          here,
          next.length === 0 && node.presence === "optional" ? REMOVE : next,
        );
      }}
      messages={problemsAt(editor.problems, here)}
    />
  );
}

// DEV-001 release 6 staging fixes (P4): a weekly schedule of local spans
// (the response hours; the attorney schedule's editor shape): seven rows,
// Monday to Sunday, each "Unavailable" or up to four "{start} to {end}"
// spans, in 15-minute steps. A day left unavailable is not stored; with no
// day at all the setting is Not set.
const WEEKDAY_NAMES: Readonly<Record<string, string>> = Object.freeze({
  mon: "Monday",
  tue: "Tuesday",
  wed: "Wednesday",
  thu: "Thursday",
  fri: "Friday",
  sat: "Saturday",
  sun: "Sunday",
});

function WeeklySpansControl({
  node,
  path,
  container,
}: NodeProps<"weekly_spans">) {
  const editor = useEditor();
  const here = [...path, node.key];
  const id = `${editor.idPrefix}-${keyOf(here)}`;
  const value = container[node.key];
  const setDay = (day: string, spans: readonly Span[]) => {
    const next = weeklyWithDay(value, day, spans);
    editor.update(here, next === null ? REMOVE : next);
  };
  const time = (
    day: string,
    spans: readonly Span[],
    index: number,
    side: 0 | 1,
  ) => (
    <select
      className="selx"
      aria-label={`${WEEKDAY_NAMES[day]} span ${index + 1} ${side === 0 ? "start" : "end"}`}
      value={spans[index]?.[side] ?? ""}
      onChange={(event) =>
        setDay(
          day,
          spans.map((span, i) =>
            i !== index
              ? span
              : side === 0
                ? ([event.currentTarget.value, span[1]] as const)
                : ([span[0], event.currentTarget.value] as const),
          ),
        )
      }
    >
      {(side === 0 ? QUARTER_HOURS.slice(0, -1) : QUARTER_HOURS.slice(1)).map(
        (t) => (
          <option key={t} value={t}>
            {t}
          </option>
        ),
      )}
    </select>
  );
  return (
    <Frame
      id={id}
      label={node.label}
      hint={node.hint}
      messages={problemsAt(editor.problems, here)}
      group
    >
      <div className="st-pe-fields">
        {WEEKDAY_KEYS.map((day) => {
          const spans = spansOf(value, day);
          return (
            <div key={day} className="st-pe-line">
              <strong>{WEEKDAY_NAMES[day]}</strong>{" "}
              {spans.length === 0 ? <span>Unavailable</span> : null}
              {spans.map((_, index) => (
                <span key={index} className="st-pe-add">
                  {time(day, spans, index, 0)} to {time(day, spans, index, 1)}
                  <button
                    type="button"
                    className="st-pe-x"
                    aria-label={`Remove ${WEEKDAY_NAMES[day]} span ${index + 1}`}
                    onClick={() =>
                      setDay(
                        day,
                        spans.filter((__, i) => i !== index),
                      )
                    }
                  >
                    ×
                  </button>
                </span>
              ))}
              {spans.length < 4 ? (
                <button
                  type="button"
                  className="st-link"
                  onClick={() => {
                    const last = spans[spans.length - 1]?.[1] ?? "08:00";
                    const start = last >= "23:45" ? "23:00" : last;
                    const startIndex = QUARTER_HOURS.indexOf(start);
                    const end =
                      QUARTER_HOURS[Math.min(startIndex + 4, 96)] ?? "24:00";
                    setDay(day, [...spans, [start, end] as const]);
                  }}
                >
                  Add a span
                </button>
              ) : null}
            </div>
          );
        })}
      </div>
      {isPlainRecord(value) ? (
        <button
          type="button"
          className="st-link st-pe-clear"
          onClick={() => editor.update(here, REMOVE)}
        >
          Clear the response hours (Not set)
        </button>
      ) : null}
    </Frame>
  );
}

function MultiControl({ node, path, container }: NodeProps<"multi">) {
  const editor = useEditor();
  const here = [...path, node.key];
  const id = `${editor.idPrefix}-${keyOf(here)}`;
  const present = has(container, node.key);
  const list = listOf(container[node.key]);
  return (
    <Frame
      id={id}
      label={node.label}
      hint={present ? undefined : "Not set: no list is configured."}
      messages={problemsAt(editor.problems, here)}
      group
    >
      <div className="st-pe-checks">
        {node.options.map((option) => (
          <label key={option} className="check rz-choice">
            <input
              type="checkbox"
              checked={list.includes(option)}
              onChange={(event) =>
                editor.update(
                  here,
                  event.currentTarget.checked
                    ? node.options.filter(
                        (o) => o === option || list.includes(o),
                      )
                    : list.filter((o) => o !== option),
                )
              }
            />
            <span>{notificationLabel(option)}</span>
          </label>
        ))}
      </div>
      {present ? (
        <button
          type="button"
          className="st-link st-pe-clear"
          onClick={() => editor.update(here, REMOVE)}
        >
          Clear the list (Not set)
        </button>
      ) : null}
    </Frame>
  );
}

function GroupControl({ node, path, container }: NodeProps<"group">) {
  const editor = useEditor();
  const here = [...path, node.key];
  const id = `${editor.idPrefix}-${keyOf(here)}`;
  const value = container[node.key];
  const inner: Value = isPlainRecord(value) ? value : {};
  return (
    <fieldset
      className={
        node.layout === "component" ? "st-pe-group comp" : "st-pe-group"
      }
      id={id}
    >
      <legend className="st-pe-legend">{node.label}</legend>
      {node.hint === undefined ? null : (
        <p className="st-pe-line">{node.hint}</p>
      )}
      {node.layout === "component" && isPlainRecord(value) ? (
        <p className="st-pe-now">{feeLine(inner, editor.root.currency_code)}</p>
      ) : null}
      <Messages id={id} messages={problemsAt(editor.problems, here)} />
      <div
        className={node.layout === "component" ? "st-pe-grid" : "st-pe-fields"}
      >
        {node.fields.map((child) => (
          <NodeControl
            key={child.key}
            node={child}
            path={here}
            container={inner}
          />
        ))}
      </div>
    </fieldset>
  );
}

function feeLine(component: Value, currency: unknown): string {
  const points = component.basis_points;
  const fixed = component.fixed_minor;
  if (typeof points !== "number" || typeof fixed !== "number") {
    return "Enter the percentage and the fixed amount.";
  }
  const percent = `${percentFromBasisPoints(points)}%`;
  return fixed === 0
    ? percent
    : points === 0
      ? amountText(fixed, currency)
      : `${amountText(fixed, currency)} + ${percent}`;
}

function NodeControl({
  node,
  path,
  container,
}: {
  readonly node: FieldNode;
  readonly path: Path;
  readonly container: Value;
}) {
  switch (node.kind) {
    case "integer":
      return <IntegerControl node={node} path={path} container={container} />;
    case "money":
      return <MoneyControl node={node} path={path} container={container} />;
    case "percent":
      return <PercentControl node={node} path={path} container={container} />;
    case "boolean":
      return <BooleanControl node={node} path={path} container={container} />;
    case "select":
      return <SelectControl node={node} path={path} container={container} />;
    case "currency":
      return <CurrencyControl node={node} path={path} container={container} />;
    case "text":
      return <TextControl node={node} path={path} container={container} />;
    case "codes":
      return <CodesControl node={node} path={path} container={container} />;
    case "statuses":
      return <StatusesControl node={node} path={path} container={container} />;
    case "multi":
      return <MultiControl node={node} path={path} container={container} />;
    case "numbers":
      return <NumbersControl node={node} path={path} container={container} />;
    case "weekly_spans":
      return (
        <WeeklySpansControl node={node} path={path} container={container} />
      );
    case "group":
      return <GroupControl node={node} path={path} container={container} />;
    case "requests":
      return <RequestsControl />;
    default:
      return null;
  }
}

// ---------------------------------------------------------------------------
// The practice-area request requirements
// ---------------------------------------------------------------------------

// A key made from words: lowercase letters, digits and underscores, starting
// with a letter, unique among the taken ones (the validator's key shape).
export function requestKeyOf(words: string, taken: readonly string[]): string {
  let base = codeFromName(words, "lower", 36);
  if (base === "") {
    return "";
  }
  if (!/^[a-z]/.test(base)) {
    base = `k_${base}`.slice(0, 36);
  }
  if (base.length < 2) {
    base = `${base}_1`;
  }
  let key = base;
  for (let n = 2; taken.includes(key); n += 1) {
    key = `${base}_${n}`;
  }
  return REQUEST_KEY.test(key) ? key : "";
}

type ItemKind = "questions" | "acknowledgments";

function RequirementItems({
  kind,
  path,
  items,
}: {
  readonly kind: ItemKind;
  readonly path: Path;
  readonly items: readonly unknown[];
}) {
  const editor = useEditor();
  // Whether each item was added here (its key follows its words) or was
  // stored (its key stays, since answers refer to it).
  const [fresh, setFresh] = useState<readonly boolean[]>(() =>
    items.map(() => false),
  );
  const here = [...path, kind];
  const limit =
    kind === "questions"
      ? REQUEST_LIMITS.questions
      : REQUEST_LIMITS.acknowledgments;
  const keys = items.map((item) =>
    isPlainRecord(item) && typeof item.key === "string" ? item.key : "",
  );
  const words = kind === "questions" ? "label" : "text";
  const setItem = (index: number, field: string, next: unknown) => {
    let updated = setIn(items, [String(index), field], next) as unknown[];
    if (field === words && fresh[index] === true) {
      const others = keys.filter((_, i) => i !== index);
      updated = setIn(
        updated,
        [String(index), "key"],
        requestKeyOf(typeof next === "string" ? next : "", others),
      ) as unknown[];
    }
    editor.update(here, updated);
  };
  return (
    <div className="st-pe-items">
      {items.length === 0 ? (
        <p className="st-pe-empty">
          {kind === "questions" ? "No questions." : "No acknowledgments."}
        </p>
      ) : null}
      {items.map((item, index) => {
        const record: Value = isPlainRecord(item) ? item : {};
        const id = `${editor.idPrefix}-${keyOf([...here, String(index)])}`;
        const title =
          kind === "questions"
            ? `Question ${index + 1}`
            : `Acknowledgment ${index + 1}`;
        const itemPath = [...here, String(index)];
        return (
          <fieldset key={index} className="st-pe-item" id={id}>
            <legend className="st-pe-legend">{title}</legend>
            {kind === "questions" ? (
              <>
                <Frame
                  id={`${id}-label`}
                  label="The question"
                  hint={`1 to ${REQUEST_LIMITS.labelMax} characters. Wording is the owner's or counsel's.`}
                  messages={problemsAt(editor.problems, [...itemPath, "label"])}
                >
                  <input
                    id={`${id}-label`}
                    className="inp"
                    type="text"
                    value={typeof record.label === "string" ? record.label : ""}
                    maxLength={REQUEST_LIMITS.labelMax * 2}
                    onChange={(event) =>
                      setItem(index, "label", event.currentTarget.value)
                    }
                  />
                </Frame>
                <Frame
                  id={`${id}-help`}
                  label="Help under the question (optional)"
                  messages={problemsAt(editor.problems, [...itemPath, "help"])}
                >
                  <input
                    id={`${id}-help`}
                    className="inp"
                    type="text"
                    value={typeof record.help === "string" ? record.help : ""}
                    maxLength={REQUEST_LIMITS.helpMax * 2}
                    onChange={(event) =>
                      setItem(
                        index,
                        "help",
                        event.currentTarget.value === ""
                          ? null
                          : event.currentTarget.value,
                      )
                    }
                  />
                </Frame>
                <div className="st-pe-pair">
                  <Frame
                    id={`${id}-required`}
                    label="An answer is"
                    messages={problemsAt(editor.problems, [
                      ...itemPath,
                      "required",
                    ])}
                    group
                  >
                    <Radios
                      name={`${id}-required`}
                      options={[
                        { value: "yes", label: "Required" },
                        { value: "no", label: "Optional" },
                      ]}
                      value={
                        record.required === true
                          ? "yes"
                          : record.required === false
                            ? "no"
                            : null
                      }
                      onChange={(next) =>
                        setItem(index, "required", next === "yes")
                      }
                    />
                  </Frame>
                  <AnswerLength
                    id={`${id}-max`}
                    path={[...itemPath, "max_length"]}
                    stored={record.max_length}
                    onValue={(v) => setItem(index, "max_length", v)}
                  />
                </div>
              </>
            ) : (
              <Frame
                id={`${id}-text`}
                label="What the attorney acknowledges"
                hint={`1 to ${REQUEST_LIMITS.acknowledgmentMax.toLocaleString("en-US")} characters. Wording is the owner's or counsel's.`}
                messages={problemsAt(editor.problems, [...itemPath, "text"])}
              >
                <textarea
                  id={`${id}-text`}
                  className="ta"
                  rows={2}
                  value={typeof record.text === "string" ? record.text : ""}
                  maxLength={REQUEST_LIMITS.acknowledgmentMax * 2}
                  onChange={(event) =>
                    setItem(index, "text", event.currentTarget.value)
                  }
                />
              </Frame>
            )}
            <div className="st-pe-itemfoot">
              <details className="st-tech">
                <summary>Technical details</summary>
                <div className="st-tech-body">
                  <p className="st-pe-mono">{`Key: ${keys[index] === "" ? "made from the words once typed" : keys[index]}`}</p>
                </div>
              </details>
              <Button
                variant="tertiary"
                onClick={() => {
                  setFresh(fresh.filter((_, i) => i !== index));
                  editor.update(
                    here,
                    items.filter((_, i) => i !== index),
                  );
                }}
              >
                Remove
              </Button>
            </div>
          </fieldset>
        );
      })}
      {items.length < limit ? (
        <Button
          variant="secondary"
          onClick={() => {
            setFresh([...fresh, true]);
            editor.update(here, [
              ...items,
              kind === "questions"
                ? { key: "", label: "", help: null }
                : { key: "", text: "" },
            ]);
          }}
        >
          {kind === "questions" ? "Add a question" : "Add an acknowledgment"}
        </Button>
      ) : (
        <p className="st-pe-empty">{`At most ${limit}.`}</p>
      )}
    </div>
  );
}

function AnswerLength({
  id,
  path,
  stored,
  onValue,
}: {
  readonly id: string;
  readonly path: Path;
  readonly stored: unknown;
  readonly onValue: (value: unknown) => void;
}) {
  const editor = useEditor();
  const messages = problemsAt(editor.problems, path);
  return (
    <Frame
      id={id}
      label="Longest answer"
      hint={`1 to ${REQUEST_LIMITS.answerMax.toLocaleString("en-US")} characters.`}
      messages={messages}
    >
      <PlainWhole
        id={id}
        path={path}
        stored={typeof stored === "number" ? stored : undefined}
        onValue={(v) => onValue(v === REMOVE ? REMOVE : v)}
        bad={messages.length > 0}
        suffix="characters"
      />
    </Frame>
  );
}

function RequirementList({
  path,
  label,
}: {
  readonly path: Path;
  readonly label: string;
}) {
  const editor = useEditor();
  const value = valueAt(editor.root, path);
  const present =
    valueAt(editor.root, path.slice(0, -1)) !== undefined &&
    has(valueAt(editor.root, path.slice(0, -1)), path[path.length - 1]);
  const id = `${editor.idPrefix}-${keyOf(path)}`;
  const reqs: Value | null = isPlainRecord(value) ? value : null;
  const documents: Value =
    reqs !== null && isPlainRecord(reqs.documents) ? reqs.documents : {};
  return (
    <fieldset className="st-pe-group" id={id}>
      <legend className="st-pe-legend">{label}</legend>
      <Radios
        name={`${id}-mode`}
        options={[
          { value: "none", label: "No requirements" },
          { value: "reqs", label: "Ask for requirements" },
        ]}
        value={!present ? null : value === null ? "none" : "reqs"}
        onChange={(next) =>
          editor.update(
            path,
            next === "none"
              ? null
              : (reqs ?? { questions: [], documents: {}, acknowledgments: [] }),
          )
        }
      />
      <Messages id={id} messages={problemsAt(editor.problems, path)} />
      {reqs === null ? null : (
        <div className="st-pe-fields">
          <Frame
            id={`${id}-statement`}
            label="A written statement is"
            messages={problemsAt(editor.problems, [
              ...path,
              "statement_required",
            ])}
            group
          >
            <Radios
              name={`${id}-statement`}
              options={[
                { value: "yes", label: "Required" },
                { value: "no", label: "Not required" },
              ]}
              value={
                reqs.statement_required === true
                  ? "yes"
                  : reqs.statement_required === false
                    ? "no"
                    : null
              }
              onChange={(next) =>
                editor.update([...path, "statement_required"], next === "yes")
              }
            />
          </Frame>
          <RequirementItems
            kind="questions"
            path={path}
            items={listOf(reqs.questions)}
          />
          <div className="st-pe-pair">
            <Frame
              id={`${id}-docs`}
              label="Supporting documents are"
              messages={problemsAt(editor.problems, [
                ...path,
                "documents",
                "required",
              ])}
              group
            >
              <Radios
                name={`${id}-docs`}
                options={[
                  { value: "yes", label: "Required" },
                  { value: "no", label: "Not required" },
                ]}
                value={
                  documents.required === true
                    ? "yes"
                    : documents.required === false
                      ? "no"
                      : null
                }
                onChange={(next) =>
                  editor.update(
                    [...path, "documents", "required"],
                    next === "yes",
                  )
                }
              />
            </Frame>
            <Frame
              id={`${id}-count`}
              label="Most documents"
              hint={`0 to ${REQUEST_LIMITS.documents}.`}
              messages={problemsAt(editor.problems, [
                ...path,
                "documents",
                "max_count",
              ])}
            >
              <select
                id={`${id}-count`}
                className="selx"
                value={
                  typeof documents.max_count === "number"
                    ? String(documents.max_count)
                    : ""
                }
                onChange={(event) =>
                  editor.update(
                    [...path, "documents", "max_count"],
                    event.currentTarget.value === ""
                      ? REMOVE
                      : Number(event.currentTarget.value),
                  )
                }
              >
                <option value="">Choose…</option>
                {Array.from(
                  { length: REQUEST_LIMITS.documents + 1 },
                  (_, n) => (
                    <option key={n} value={String(n)}>
                      {String(n)}
                    </option>
                  ),
                )}
              </select>
            </Frame>
          </div>
          <RequirementItems
            kind="acknowledgments"
            path={path}
            items={listOf(reqs.acknowledgments)}
          />
        </div>
      )}
    </fieldset>
  );
}

function RequirementSet({
  path,
  title,
  nullable,
  onRemove,
}: {
  readonly path: Path;
  readonly title: string;
  readonly nullable: boolean;
  readonly onRemove?: () => void;
}) {
  const editor = useEditor();
  const value = valueAt(editor.root, path);
  const parent = valueAt(editor.root, path.slice(0, -1));
  const present = has(parent, path[path.length - 1]);
  const id = `${editor.idPrefix}-${keyOf(path)}`;
  return (
    <section className="st-pe-set" aria-labelledby={`${id}-title`}>
      <div className="st-pe-sethead">
        <h4 className="st-pe-settitle" id={`${id}-title`}>
          {title}
        </h4>
        {onRemove === undefined ? null : (
          <Button variant="tertiary" onClick={onRemove}>
            Remove
          </Button>
        )}
      </div>
      {nullable ? (
        <Radios
          name={`${id}-mode`}
          options={[
            { value: "none", label: "No requirements for every practice area" },
            { value: "set", label: "Requirements for every practice area" },
          ]}
          value={!present ? null : value === null ? "none" : "set"}
          onChange={(next) =>
            editor.update(
              path,
              next === "none" ? null : isPlainRecord(value) ? value : {},
            )
          }
        />
      ) : null}
      <Messages id={id} messages={problemsAt(editor.problems, path)} />
      {isPlainRecord(value) ? (
        <>
          <RequirementList
            path={[...path, "area"]}
            label="When an attorney asks to offer the practice area"
          />
          <RequirementList
            path={[...path, "subcategories"]}
            label="When an attorney asks to add focus items"
          />
        </>
      ) : null}
    </section>
  );
}

function RequestsControl() {
  const editor = useEditor();
  const areas = isPlainRecord(editor.root.areas) ? editor.root.areas : null;
  const used = areas === null ? [] : Object.keys(areas);
  const names: Record<string, string> = {};
  for (const area of editor.areas ?? []) {
    names[area.code] = area.name;
  }
  const available = (editor.areas ?? []).filter(
    (area) => !used.includes(area.code),
  );
  const [choice, setChoice] = useState("");
  return (
    <div className="st-pe-fields">
      <RequirementSet path={["default"]} title="Every practice area" nullable />
      <section
        className="st-pe-set"
        aria-labelledby={`${editor.idPrefix}-areas-title`}
      >
        <div className="st-pe-sethead">
          <h4 className="st-pe-settitle" id={`${editor.idPrefix}-areas-title`}>
            Specific practice areas
          </h4>
        </div>
        <p className="st-pe-note">
          Requirements for one practice area replace those for every practice
          area when an attorney asks for that one.
        </p>
        {used.map((code) => (
          <RequirementSet
            key={code}
            path={["areas", code]}
            title={areaName(code, names)}
            nullable={false}
            onRemove={() => {
              const rest = { ...(areas ?? {}) };
              delete rest[code];
              editor.update(["areas"], rest);
            }}
          />
        ))}
        {editor.areas === null ? (
          <p className="st-pe-note">
            The practice areas could not be listed right now, so requirements
            for a specific practice area can&apos;t be added here.
          </p>
        ) : available.length === 0 ? null : (
          <span className="st-pe-add">
            <select
              className="selx"
              aria-label="Practice area"
              value={choice}
              onChange={(event) => setChoice(event.currentTarget.value)}
            >
              <option value="">Choose a practice area…</option>
              {available.map((area) => (
                <option key={area.code} value={area.code}>
                  {area.name}
                </option>
              ))}
            </select>
            <Button
              variant="secondary"
              disabled={choice === "" || used.length >= REQUEST_LIMITS.areas}
              onClick={() => {
                editor.update(["areas", choice], {});
                setChoice("");
              }}
            >
              Add requirements for it
            </Button>
          </span>
        )}
      </section>
    </div>
  );
}

// ---------------------------------------------------------------------------
// The editor
// ---------------------------------------------------------------------------

export function ParameterEditor({
  idPrefix,
  typeCode,
  jurisdictionScoped,
  initial,
  areas,
  errors,
  onBlocking,
}: {
  readonly idPrefix: string;
  readonly typeCode: string;
  readonly jurisdictionScoped: boolean;
  // The stored settings of the version being revised or succeeded, or null
  // for a new version.
  readonly initial: Readonly<Record<string, unknown>> | null;
  readonly areas: readonly CatalogArea[] | null;
  // The server's messages for the "parameters" field.
  readonly errors?: readonly string[];
  readonly onBlocking?: (blocking: boolean) => void;
}) {
  const schema = parameterSchemaOf(typeCode, jurisdictionScoped);
  const [value, setValue] = useState<Value>(() =>
    initial === null
      ? startingValue(typeCode, jurisdictionScoped)
      : jsonCopy({ ...initial }),
  );
  const [generation, setGeneration] = useState(0);
  const [inputErrors, setInputErrors] = useState<
    Readonly<Record<string, string>>
  >({});
  const [jsonDraft, setJsonDraft] = useState<string | null>(null);
  const [jsonError, setJsonError] = useState<string | null>(null);
  const problems = useMemo(
    () => parameterProblems(typeCode, jurisdictionScoped, value),
    [typeCode, jurisdictionScoped, value],
  );
  const blocking = Object.keys(inputErrors).length > 0;
  useEffect(() => {
    onBlocking?.(blocking);
  }, [blocking, onBlocking]);
  const editor: Editor = {
    root: value,
    idPrefix,
    update: (path, next) =>
      setValue((current) => setIn(current, path, next) as Value),
    report: (key, message) =>
      setInputErrors((current) => {
        if (message === null) {
          if (!(key in current)) {
            return current;
          }
          const rest = { ...current };
          delete rest[key];
          return rest;
        }
        return current[key] === message
          ? current
          : { ...current, [key]: message };
      }),
    inputErrors,
    problems,
    areas,
  };
  const canonical = JSON.stringify(value);
  const others = schema === null ? [] : otherKeys(schema, value);
  const extras = problems.filter((p) => p.kind === "extra");
  const notReady = problems.filter((p) => p.kind !== "extra");
  // DEV-001 release 6 staging fixes (P4, RA C6): accepted combinations
  // that hide or shorten something (never blocking).
  const warnings =
    typeCode === "scheduling" ? schedulingPolicyWarnings(value) : [];
  return (
    <EditorContext.Provider value={editor}>
      <div className="st-pe" data-type={typeCode}>
        <input type="hidden" name="parameters" value={canonical} />
        {errors === undefined || errors.length === 0 ? null : (
          <Alert
            tone="error"
            title="These settings weren't accepted"
            role="alert"
          >
            <ul>
              {errors.map((message) => (
                <li key={message}>{message}</li>
              ))}
            </ul>
          </Alert>
        )}
        {schema === null ? (
          <Alert tone="information" title="Settings not defined yet">
            The database checks no settings for this policy type yet, so this
            version is saved with no settings. Nothing needs to be filled in
            here.
          </Alert>
        ) : (
          <div className="st-pe-fields" key={generation}>
            <p className="st-pe-title">{schema.title}</p>
            {schema.fields.map((node) => (
              <NodeControl
                key={node.key}
                node={node}
                path={[]}
                container={value}
              />
            ))}
          </div>
        )}
        {others.length > 0 && schema !== null && schema.open ? (
          <div className="st-pe-other">
            <p className="st-pe-legend">Other settings, kept as they are</p>
            <ul className="st-pe-tokens">
              {others.map((key) => (
                <li key={key} className="st-pe-token">
                  <span>{humanizeCode(key)}</span>
                  <button
                    type="button"
                    className="st-pe-x"
                    aria-label={`Remove ${humanizeCode(key)}`}
                    onClick={() => editor.update([key], REMOVE)}
                  >
                    ×
                  </button>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        {warnings.length === 0 ? null : (
          <Alert tone="information" title="Worth checking" role="status">
            <ul>
              {warnings.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          </Alert>
        )}
        {extras.length === 0 ? null : (
          <Alert
            tone="warning"
            title="Settings this policy type doesn't accept"
            role="status"
          >
            <ul className="st-pe-extras">
              {extras.map((problem) => (
                <li key={keyOf(problem.path)}>
                  <span>{problem.message}</span>{" "}
                  <button
                    type="button"
                    className="st-link"
                    onClick={() => editor.update(problem.path, REMOVE)}
                  >
                    Remove it
                  </button>
                </li>
              ))}
            </ul>
          </Alert>
        )}
        {blocking ? (
          <Alert
            tone="error"
            title="Fix the highlighted entries before saving"
            role="alert"
          >
            An entry can&apos;t be stored as typed. Nothing is sent until it is
            fixed or emptied.
          </Alert>
        ) : null}
        {schema === null ? null : notReady.length === 0 &&
          extras.length === 0 ? (
          <p className="st-pe-ready">
            Ready for approval: these settings pass the checks the database runs
            at approval (it checks them again then).
          </p>
        ) : (
          <details className="st-pe-notready" open={notReady.length <= 6}>
            <summary>{`Not ready for approval: ${notReady.length + extras.length} ${
              notReady.length + extras.length === 1 ? "setting" : "settings"
            } to complete or fix. A draft can still be saved.`}</summary>
            <ul>
              {notReady.map((problem) => (
                <li key={`${keyOf(problem.path)}-${problem.message}`}>
                  {problem.message}
                </li>
              ))}
            </ul>
          </details>
        )}
        <details className="st-tech">
          <summary>Technical details</summary>
          <div className="st-tech-body">
            <p className="st-pe-mono">{`Policy type: ${typeCode}`}</p>
            <details className="st-pe-advanced">
              <summary>Advanced: the settings as JSON</summary>
              <div className="st-tech-body">
                <textarea
                  className="ta st-pe-json"
                  aria-label="The settings as JSON"
                  rows={10}
                  spellCheck={false}
                  value={jsonDraft ?? JSON.stringify(value, null, 2)}
                  onChange={(event) => {
                    setJsonDraft(event.currentTarget.value);
                    setJsonError(null);
                  }}
                />
                {jsonError === null ? null : (
                  <Messages id={`${idPrefix}-json`} messages={[jsonError]} />
                )}
                <span className="st-pe-add">
                  <Button
                    variant="secondary"
                    disabled={jsonDraft === null}
                    onClick={() => {
                      try {
                        const parsed: unknown = JSON.parse(jsonDraft ?? "");
                        if (!isPlainRecord(parsed)) {
                          setJsonError(
                            "The settings must be a JSON object ({ … }).",
                          );
                          return;
                        }
                        setValue(parsed);
                        setInputErrors({});
                        setGeneration((g) => g + 1);
                        setJsonDraft(null);
                      } catch {
                        setJsonError("This is not valid JSON.");
                      }
                    }}
                  >
                    Use this JSON
                  </Button>
                  <Button
                    variant="tertiary"
                    disabled={jsonDraft === null}
                    onClick={() => {
                      setJsonDraft(null);
                      setJsonError(null);
                    }}
                  >
                    Discard JSON edits
                  </Button>
                </span>
              </div>
            </details>
          </div>
        </details>
      </div>
    </EditorContext.Provider>
  );
}
