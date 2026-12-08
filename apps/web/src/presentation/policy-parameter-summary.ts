// A policy version's settings in plain words, and what changed against the
// version it supersedes (DEV-001 release 4, pass 15b; UX plan packages 4 and
// 8; HOSTED-UX-AUDIT S4).
//
// Presentation only. Every line is derived from the stored parameters and
// the descriptor's own labels (policy-parameter-schemas.ts): "Client fee:
// $0.50 + 2.5%, minimum $1.00, maximum $20.00" says exactly what the stored
// numbers say and nothing more. A setting the descriptor does not describe
// is listed by its own key; a type with no descriptor says its settings are
// not defined yet. Nothing here decides or suggests a value.

import {
  currencyDigits,
  durationOf,
  isPlainRecord,
  labelsAt,
  nodeAt,
  otherKeys,
  parameterProblems,
  parameterSchemaOf,
  percentFromBasisPoints,
  spansOf,
  valueAt,
  WEEKDAY_KEYS,
  weeklySpansValid,
  type FieldNode,
  type Path,
  type Problem,
  type Unit,
} from "../application/policy-parameter-schemas.ts";
import { humanizeCode } from "./code-labels.ts";
import { NOTIFICATION_LABELS } from "./communication-labels.ts";

export type SummaryRow = {
  readonly label: string;
  readonly value: string;
};

export type ParameterSummary = {
  // False when the type has no settings the database checks.
  readonly defined: boolean;
  readonly title: string | null;
  readonly rows: readonly SummaryRow[];
  // Keys the descriptor does not describe, kept as they are.
  readonly other: readonly string[];
  // What the database's validator would refuse (the mirror's reading).
  readonly problems: readonly Problem[];
};

const DURATION_WORDS = {
  seconds: ["second", "seconds"],
  minutes: ["minute", "minutes"],
  hours: ["hour", "hours"],
  days: ["day", "days"],
} as const;

function plural(n: number, words: readonly [string, string]): string {
  return `${n.toLocaleString("en-US")} ${n === 1 ? words[0] : words[1]}`;
}

export function secondsText(seconds: number): string {
  const { amount, unit } = durationOf(seconds);
  return plural(amount, DURATION_WORDS[unit]);
}

export function wholeText(value: number, unit: Unit): string {
  switch (unit) {
    case "seconds":
      return secondsText(value);
    case "minutes":
      return plural(value, ["minute", "minutes"]);
    case "days":
      return plural(value, ["day", "days"]);
    case "characters":
      return plural(value, ["character", "characters"]);
    default:
      return value.toLocaleString("en-US");
  }
}

// An amount in minor units with its currency's symbol and decimal places
// ("$0.50"); in minor units when the currency is not known.
export function amountText(minor: number, currency: unknown): string {
  const digits = currencyDigits(currency);
  if (digits === null || typeof currency !== "string") {
    return `${minor.toLocaleString("en-US")} (minor units)`;
  }
  try {
    return new Intl.NumberFormat("en-US", {
      style: "currency",
      currency,
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
    }).format(minor / 10 ** digits);
  } catch {
    return `${minor.toLocaleString("en-US")} (minor units)`;
  }
}

function listText(items: readonly string[]): string {
  if (items.length === 0) {
    return "None";
  }
  if (items.length === 1) {
    return items[0];
  }
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

export function notificationLabel(code: string): string {
  return (
    (NOTIFICATION_LABELS as Readonly<Record<string, string>>)[code] ??
    humanizeCode(code)
  );
}

function jsonText(value: unknown): string {
  if (value === null) {
    return "None";
  }
  if (typeof value === "boolean") {
    return value ? "Yes" : "No";
  }
  if (typeof value === "number") {
    return value.toLocaleString("en-US");
  }
  if (typeof value === "string") {
    return value;
  }
  if (Array.isArray(value)) {
    return listText(value.map(jsonText));
  }
  return JSON.stringify(value);
}

// One stored value of a described key, in words.
export function nodeValueText(
  node: FieldNode,
  value: unknown,
  root: unknown,
  present: boolean,
): string {
  if (!present) {
    return "Not set";
  }
  if (value === null && "nullLabel" in node && node.nullLabel !== undefined) {
    return node.nullLabel;
  }
  switch (node.kind) {
    case "integer":
      return typeof value === "number"
        ? wholeText(value, node.unit)
        : jsonText(value);
    case "money":
      return typeof value === "number"
        ? amountText(value, valueAt(root, node.currency))
        : jsonText(value);
    case "percent":
      return typeof value === "number"
        ? `${percentFromBasisPoints(value)}%`
        : jsonText(value);
    case "boolean":
      return value === true
        ? node.yes
        : value === false
          ? node.no
          : jsonText(value);
    case "select":
      return (
        node.options.find((option) => option.value === value)?.label ??
        jsonText(value)
      );
    case "codes":
      return Array.isArray(value)
        ? listText(
            value.map((v) =>
              typeof v === "string" ? humanizeCode(v) : jsonText(v),
            ),
          )
        : jsonText(value);
    case "statuses":
      return Array.isArray(value)
        ? value.length === 0
          ? "None"
          : listText(value.map((v) => `“${jsonText(v)}”`))
        : jsonText(value);
    case "multi":
      return Array.isArray(value)
        ? listText(
            value.map((v) =>
              typeof v === "string" ? notificationLabel(v) : jsonText(v),
            ),
          )
        : jsonText(value);
    case "numbers":
      return Array.isArray(value) && value.every((v) => typeof v === "number")
        ? node.unit === "seconds"
          ? listText(value.map((v) => secondsText(v)))
          : `${listText(value.map((v) => v.toLocaleString("en-US")))} ${
              node.unit === "minutes" ? "minutes" : ""
            }`.trim()
        : jsonText(value);
    case "weekly_spans":
      return weeklySpansText(value);
    default:
      return jsonText(value);
  }
}

// DEV-001 release 6 staging fixes (P4): a weekly schedule in words,
// "Mon 08:00 to 20:00; Tue …; Sat Unavailable" (every day listed).
const SHORT_DAYS: Readonly<Record<string, string>> = Object.freeze({
  mon: "Mon",
  tue: "Tue",
  wed: "Wed",
  thu: "Thu",
  fri: "Fri",
  sat: "Sat",
  sun: "Sun",
});

export function weeklySpansText(value: unknown): string {
  if (!weeklySpansValid(value)) {
    return jsonText(value);
  }
  return WEEKDAY_KEYS.map((day) => {
    const spans = spansOf(value, day);
    return `${SHORT_DAYS[day]} ${
      spans.length === 0
        ? "Unavailable"
        : spans.map(([a, b]) => `${a} to ${b}`).join(", ")
    }`;
  }).join("; ");
}

// A fee component on one line: "$0.50 + 2.5%, minimum $1.00, no maximum".
export function feeComponentText(
  component: unknown,
  currency: unknown,
): string {
  if (!isPlainRecord(component)) {
    return jsonText(component);
  }
  const points = component.basis_points;
  const fixed = component.fixed_minor;
  const minimum = component.minimum_minor;
  const maximum = component.maximum_minor;
  if (typeof points !== "number" || typeof fixed !== "number") {
    return "Not complete";
  }
  const percent = `${percentFromBasisPoints(points)}%`;
  const core =
    fixed === 0
      ? percent
      : points === 0
        ? amountText(fixed, currency)
        : `${amountText(fixed, currency)} + ${percent}`;
  const low =
    minimum === null
      ? "no minimum"
      : typeof minimum === "number"
        ? `minimum ${amountText(minimum, currency)}`
        : "minimum not set";
  const high =
    maximum === null
      ? "no maximum"
      : typeof maximum === "number"
        ? `maximum ${amountText(maximum, currency)}`
        : "maximum not set";
  return `${core}, ${low}, ${high}`;
}

function nodeRows(
  rows: SummaryRow[],
  fields: readonly FieldNode[],
  container: Record<string, unknown>,
  root: Record<string, unknown>,
  prefix: readonly string[],
): void {
  for (const node of fields) {
    if (node.kind === "constant" || node.kind === "requests") {
      continue;
    }
    const present = Object.prototype.hasOwnProperty.call(container, node.key);
    const value = container[node.key];
    const label = [...prefix, node.label].join(" › ");
    if (node.kind === "group") {
      if (node.layout === "component") {
        rows.push({
          label,
          value: present
            ? feeComponentText(value, root.currency_code)
            : "Not set",
        });
      } else if (isPlainRecord(value)) {
        nodeRows(rows, node.fields, value, root, [...prefix, node.label]);
      } else {
        rows.push({ label, value: present ? jsonText(value) : "Not set" });
      }
      continue;
    }
    rows.push({ label, value: nodeValueText(node, value, root, present) });
  }
}

// --- The practice-area request requirements --------------------------------

function requirementListText(reqs: unknown): string {
  if (reqs === null) {
    return "No requirements";
  }
  if (!isPlainRecord(reqs)) {
    return jsonText(reqs);
  }
  const parts: string[] = [];
  if (typeof reqs.statement_required === "boolean") {
    parts.push(
      reqs.statement_required
        ? "a statement is required"
        : "no statement required",
    );
  }
  if (Array.isArray(reqs.questions)) {
    const labels = reqs.questions
      .map((q) =>
        isPlainRecord(q) && typeof q.label === "string" ? `“${q.label}”` : null,
      )
      .filter((l): l is string => l !== null);
    parts.push(
      reqs.questions.length === 0
        ? "no questions"
        : `${plural(reqs.questions.length, ["question", "questions"])} (${labels.join(", ")})`,
    );
  }
  if (isPlainRecord(reqs.documents)) {
    const count = reqs.documents.max_count;
    const required = reqs.documents.required;
    parts.push(
      typeof count === "number"
        ? count === 0
          ? "no documents"
          : `${required === true ? "documents required" : "documents optional"}, up to ${count}`
        : "documents not set",
    );
  }
  if (Array.isArray(reqs.acknowledgments)) {
    parts.push(
      reqs.acknowledgments.length === 0
        ? "no acknowledgments"
        : plural(reqs.acknowledgments.length, [
            "acknowledgment",
            "acknowledgments",
          ]),
    );
  }
  const sentence = parts.join("; ");
  return sentence.charAt(0).toUpperCase() + sentence.slice(1);
}

function requirementSetRows(
  rows: SummaryRow[],
  set: unknown,
  label: string,
): void {
  if (set === null) {
    rows.push({ label, value: "No requirements set" });
    return;
  }
  if (!isPlainRecord(set)) {
    rows.push({ label, value: jsonText(set) });
    return;
  }
  rows.push({
    label: `${label} › Offering the practice area`,
    value: Object.prototype.hasOwnProperty.call(set, "area")
      ? requirementListText(set.area)
      : "Not set",
  });
  rows.push({
    label: `${label} › Adding focus items`,
    value: Object.prototype.hasOwnProperty.call(set, "subcategories")
      ? requirementListText(set.subcategories)
      : "Not set",
  });
}

export function areaName(
  code: string,
  areaNames: Readonly<Record<string, string>>,
): string {
  return areaNames[code] ?? humanizeCode(code);
}

function requestRows(
  rows: SummaryRow[],
  value: Record<string, unknown>,
  areaNames: Readonly<Record<string, string>>,
): void {
  if (Object.prototype.hasOwnProperty.call(value, "default")) {
    requirementSetRows(rows, value.default, "Every practice area");
  } else {
    rows.push({ label: "Every practice area", value: "Not set" });
  }
  if (isPlainRecord(value.areas)) {
    for (const [code, set] of Object.entries(value.areas)) {
      requirementSetRows(rows, set, areaName(code, areaNames));
    }
  }
}

// The settings of one version in words.
export function parameterSummary(
  typeCode: string,
  jurisdictionScoped: boolean,
  parameters: unknown,
  areaNames: Readonly<Record<string, string>> = {},
): ParameterSummary {
  const schema = parameterSchemaOf(typeCode, jurisdictionScoped);
  if (schema === null || !isPlainRecord(parameters)) {
    return Object.freeze({
      defined: schema !== null,
      title: schema?.title ?? null,
      rows: Object.freeze([]),
      other: Object.freeze(
        isPlainRecord(parameters) ? Object.keys(parameters) : [],
      ),
      problems: parameterProblems(typeCode, jurisdictionScoped, parameters),
    });
  }
  const rows: SummaryRow[] = [];
  if (schema.fields[0]?.kind === "requests") {
    requestRows(rows, parameters, areaNames);
  } else {
    nodeRows(rows, schema.fields, parameters, parameters, []);
  }
  return Object.freeze({
    defined: true,
    title: schema.title,
    rows: Object.freeze(rows),
    other: otherKeys(schema, parameters),
    problems: parameterProblems(typeCode, jurisdictionScoped, parameters),
  });
}

// ---------------------------------------------------------------------------
// The field-by-field difference
// ---------------------------------------------------------------------------

export type DiffRow = {
  readonly label: string;
  readonly before: string;
  readonly after: string;
};

const ABSENT = Symbol("absent");
type Leaf = unknown | typeof ABSENT;

// Leaf values by path: objects are walked; arrays of objects are walked by
// position; every other value (and every other array) is one leaf.
function leaves(
  value: unknown,
  path: readonly string[],
  out: Map<string, { path: Path; value: unknown }>,
  atomic: (path: readonly string[]) => boolean = () => false,
): void {
  if (path.length > 0 && atomic(path)) {
    out.set(JSON.stringify(path), { path, value });
    return;
  }
  if (isPlainRecord(value)) {
    const keys = Object.keys(value);
    if (keys.length === 0) {
      out.set(JSON.stringify(path), { path, value });
      return;
    }
    for (const key of keys) {
      leaves(value[key], [...path, key], out, atomic);
    }
    return;
  }
  if (Array.isArray(value) && value.some((entry) => isPlainRecord(entry))) {
    if (value.length === 0) {
      out.set(JSON.stringify(path), { path, value });
    }
    value.forEach((entry, index) =>
      leaves(entry, [...path, String(index)], out, atomic),
    );
    return;
  }
  out.set(JSON.stringify(path), { path, value });
}

const REQUEST_WORDS: Readonly<Record<string, string>> = {
  default: "Every practice area",
  area: "Offering the practice area",
  subcategories: "Adding focus items",
  statement_required: "Statement required",
  questions: "Questions",
  label: "Question",
  help: "Help",
  required: "Required",
  max_length: "Longest answer",
  documents: "Documents",
  max_count: "Most documents",
  acknowledgments: "Acknowledgments",
  text: "Words",
  key: "Key",
};

function requestLabel(
  path: Path,
  areaNames: Readonly<Record<string, string>>,
): string {
  const words: string[] = [];
  for (let i = 0; i < path.length; i += 1) {
    const key = path[i];
    if (path[i - 1] === "areas") {
      words.push(areaName(key, areaNames));
    } else if (key === "areas") {
      continue;
    } else if (/^\d+$/.test(key)) {
      const parent = path[i - 1];
      words.push(
        `${parent === "acknowledgments" ? "Acknowledgment" : "Question"} ${Number(key) + 1}`,
      );
    } else if (key === "questions" || key === "acknowledgments") {
      if (!/^\d+$/.test(path[i + 1] ?? "")) {
        words.push(REQUEST_WORDS[key]);
      }
    } else {
      words.push(REQUEST_WORDS[key] ?? humanizeCode(key));
    }
  }
  return words.join(" › ");
}

function leafText(
  typeCode: string,
  jurisdictionScoped: boolean,
  path: Path,
  value: Leaf,
  root: unknown,
): string {
  if (value === ABSENT) {
    return "Not set";
  }
  const schema = parameterSchemaOf(typeCode, jurisdictionScoped);
  const node = schema === null ? null : nodeAt(schema, path);
  if (node !== null && node.kind !== "group" && node.kind !== "requests") {
    return nodeValueText(node, value, root, true);
  }
  if (path[path.length - 1] === "max_length" && typeof value === "number") {
    return wholeText(value, "characters");
  }
  return jsonText(value);
}

// What changed from one version's parameters to the next, one row per
// changed setting, in the newer version's order.
export function parameterDiff(
  typeCode: string,
  jurisdictionScoped: boolean,
  before: unknown,
  after: unknown,
  areaNames: Readonly<Record<string, string>> = {},
): readonly DiffRow[] {
  const schema = parameterSchemaOf(typeCode, jurisdictionScoped);
  const was = new Map<string, { path: Path; value: unknown }>();
  const now = new Map<string, { path: Path; value: unknown }>();
  // A weekly schedule is one setting (one row), not a row per day.
  const atomic = (path: readonly string[]) =>
    schema !== null &&
    schema.fields[0]?.kind !== "requests" &&
    nodeAt(schema, path)?.kind === "weekly_spans";
  leaves(before, [], was, atomic);
  leaves(after, [], now, atomic);
  const keys = [...now.keys(), ...[...was.keys()].filter((k) => !now.has(k))];
  const rows: DiffRow[] = [];
  for (const key of keys) {
    const old = was.get(key);
    const fresh = now.get(key);
    const oldValue = old === undefined ? ABSENT : old.value;
    const newValue = fresh === undefined ? ABSENT : fresh.value;
    if (
      JSON.stringify(oldValue) === JSON.stringify(newValue) &&
      old !== undefined &&
      fresh !== undefined
    ) {
      continue;
    }
    const path = (fresh ?? old)!.path;
    if (path.length === 0) {
      continue;
    }
    const labels =
      schema !== null && schema.fields[0]?.kind !== "requests"
        ? labelsAt(schema, path)
        : null;
    rows.push({
      label:
        labels !== null
          ? labels.join(" › ")
          : typeCode === "practice_area_request"
            ? requestLabel(path, areaNames)
            : path.map(humanizeCode).join(" › "),
      before: leafText(typeCode, jurisdictionScoped, path, oldValue, before),
      after: leafText(typeCode, jurisdictionScoped, path, newValue, after),
    });
  }
  return Object.freeze(rows);
}
