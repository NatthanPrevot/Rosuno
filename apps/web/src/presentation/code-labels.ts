// Codes in plain words, and codes made from names (DEV-001 release 4, pass
// 15a; the owner's design rule that staff never read or type an internal
// code: UX plan, "Wording" and package 5).
//
// Presentation only. A known code has its own label elsewhere; humanizeCode
// is the fallback for one without (never a guess at its meaning: the words
// of the code itself, in sentence case). codeFromName proposes the code a
// form will post from the name a person typed, in the exact shape the
// database's own check accepts, and the person can still change it; the
// server checks it again exactly as before. referenceOf is the short record
// reference the design shows ("Ref. 3F2A-91C0") in place of a full id.
//
// US_REGIONS is a fixed list of factual names and USPS codes (the fifty
// states, the District of Columbia and the five inhabited territories) that
// fills the "Add a jurisdiction" form. It is a typing aid only: nothing is
// created, enabled, launched or decided by it, and no jurisdiction exists
// until a staff member saves one.

// "client_statement" -> "Client statement"; "LAUNCH_REVIEW" -> "Launch
// review". Anything that is not a code is returned trimmed as it is.
export function humanizeCode(code: string): string {
  const trimmed = code.trim();
  if (!/^[A-Za-z][A-Za-z0-9]*(?:[_\-.:][A-Za-z0-9]+)*$/.test(trimmed)) {
    return trimmed;
  }
  const words = trimmed
    .split(/[_\-.:]+/)
    .filter((word) => word.length > 0)
    .map((word) => word.toLowerCase());
  if (words.length === 0) {
    return trimmed;
  }
  const sentence = words.join(" ");
  return sentence.charAt(0).toUpperCase() + sentence.slice(1);
}

export type CodeStyle = "upper" | "lower";

// The code a name proposes: letters and digits joined by single
// underscores, in the given case, at most max characters, without a
// trailing underscore. An empty string when the name has no letter or
// digit (the person then types the code).
export function codeFromName(
  name: string,
  style: CodeStyle,
  max: number,
): string {
  const plain = name
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/&/g, " and ")
    .replace(/[^A-Za-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  const cased = style === "upper" ? plain.toUpperCase() : plain.toLowerCase();
  return cased.slice(0, max).replace(/_+$/g, "");
}

// Whether a code has the shape the database accepts: starting with a
// letter, then letters, digits or underscores, min to max characters.
export function codeShapeOk(
  code: string,
  style: CodeStyle,
  min: number,
  max: number,
): boolean {
  const pattern = style === "upper" ? /^[A-Z][A-Z0-9_]*$/ : /^[a-z][a-z0-9_]*$/;
  return code.length >= min && code.length <= max && pattern.test(code);
}

// The design's short record reference: the first eight hexadecimal digits
// of an id, in two groups of four ("3F2A-91C0"); the input itself when it is
// not an id of that shape.
export function referenceOf(id: string): string {
  const hex = id.replace(/-/g, "");
  return /^[0-9a-fA-F]{8}/.test(hex)
    ? `${hex.slice(0, 4)}-${hex.slice(4, 8)}`.toUpperCase()
    : id;
}

export type RegionType = "State" | "District" | "Territory";

// The region types the jurisdiction form offers (the database accepts any
// short text; these are the ones the US list uses).
export const REGION_TYPES: readonly RegionType[] = Object.freeze([
  "State",
  "District",
  "Territory",
]);

export type UsRegion = {
  readonly name: string;
  readonly code: string;
  readonly type: RegionType;
};

const STATES: readonly (readonly [string, string])[] = [
  ["Alabama", "AL"],
  ["Alaska", "AK"],
  ["Arizona", "AZ"],
  ["Arkansas", "AR"],
  ["California", "CA"],
  ["Colorado", "CO"],
  ["Connecticut", "CT"],
  ["Delaware", "DE"],
  ["Florida", "FL"],
  ["Georgia", "GA"],
  ["Hawaii", "HI"],
  ["Idaho", "ID"],
  ["Illinois", "IL"],
  ["Indiana", "IN"],
  ["Iowa", "IA"],
  ["Kansas", "KS"],
  ["Kentucky", "KY"],
  ["Louisiana", "LA"],
  ["Maine", "ME"],
  ["Maryland", "MD"],
  ["Massachusetts", "MA"],
  ["Michigan", "MI"],
  ["Minnesota", "MN"],
  ["Mississippi", "MS"],
  ["Missouri", "MO"],
  ["Montana", "MT"],
  ["Nebraska", "NE"],
  ["Nevada", "NV"],
  ["New Hampshire", "NH"],
  ["New Jersey", "NJ"],
  ["New Mexico", "NM"],
  ["New York", "NY"],
  ["North Carolina", "NC"],
  ["North Dakota", "ND"],
  ["Ohio", "OH"],
  ["Oklahoma", "OK"],
  ["Oregon", "OR"],
  ["Pennsylvania", "PA"],
  ["Rhode Island", "RI"],
  ["South Carolina", "SC"],
  ["South Dakota", "SD"],
  ["Tennessee", "TN"],
  ["Texas", "TX"],
  ["Utah", "UT"],
  ["Vermont", "VT"],
  ["Virginia", "VA"],
  ["Washington", "WA"],
  ["West Virginia", "WV"],
  ["Wisconsin", "WI"],
  ["Wyoming", "WY"],
];

const TERRITORIES: readonly (readonly [string, string])[] = [
  ["American Samoa", "AS"],
  ["Guam", "GU"],
  ["Northern Mariana Islands", "MP"],
  ["Puerto Rico", "PR"],
  ["U.S. Virgin Islands", "VI"],
];

export const US_REGIONS: readonly UsRegion[] = Object.freeze(
  [
    ...STATES.map(([name, code]) => ({
      name,
      code,
      type: "State" as const,
    })),
    { name: "District of Columbia", code: "DC", type: "District" as const },
    ...TERRITORIES.map(([name, code]) => ({
      name,
      code,
      type: "Territory" as const,
    })),
  ]
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((region) => Object.freeze(region)),
);

// DEV-001 release 6 (pass 17c1): the fifty states and the District of
// Columbia, in name order. Pass 18c: the same list migration 20261216010000
// inserts (the "Add all US states" action is removed; the test of pass 18c
// compares the two); the territories stay added one at a time.
export const US_STATES_AND_DC: readonly UsRegion[] = Object.freeze(
  US_REGIONS.filter((region) => region.type !== "Territory"),
);

// The regions whose name or USPS code matches a search, in list order; the
// whole list for an empty search.
export function searchRegions(query: string): readonly UsRegion[] {
  const q = query.trim().toLowerCase();
  if (q === "") {
    return US_REGIONS;
  }
  return US_REGIONS.filter(
    (region) =>
      region.name.toLowerCase().includes(q) || region.code.toLowerCase() === q,
  );
}
