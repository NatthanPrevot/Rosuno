// The items of a request for more information, each with a direct link to
// the application section (and record) it concerns (DEV-001 release 6, pass
// 18a; the owner's directive of 2026-12-01: "Simple information-request
// corrections").
//
// Pure. Review staff send one message (the composer's "Please:" list, one
// item per line, then an optional note: staff-verification.ts
// informationRequestOf); this reads the latest message back into its items
// and points each at the section that holds what it names, from the
// standard items' own wording (staff-review-labels.ts informationAsksOf and
// flagSuggestionOf) and the jurisdiction they name. An item it can't place
// points at the review, where every section is listed. Nothing here changes
// the message: the applicant still reads it as staff wrote it.

import type { InformationItem } from "./activation-checklist.ts";

export type ClaimRef = {
  readonly id: string;
  readonly jurisdiction: string;
};

const SECTION = "/attorney/professional?section=";

function placed(
  text: string,
  licences: readonly ClaimRef[],
  policies: readonly ClaimRef[],
): InformationItem {
  const lower = text.toLowerCase();
  const named = (claims: readonly ClaimRef[]) =>
    claims.find((claim) => lower.includes(claim.jurisdiction.toLowerCase())) ??
    null;
  if (
    /personal information|name shown to clients|years in practice/.test(lower)
  ) {
    return {
      text,
      href: `${SECTION}personal`,
      label: "Open personal information",
    };
  }
  if (/\blicen[cs]e\b|admission|bar number/.test(lower)) {
    const claim = named(licences);
    return {
      text,
      href:
        claim === null
          ? `${SECTION}credentials`
          : `${SECTION}credentials#licence-${claim.id}`,
      label: "Open licence",
    };
  }
  if (/insurance|policy|cover/.test(lower)) {
    // The insurance block: policies are grouped there across states.
    void policies;
    return {
      text,
      href: `${SECTION}credentials#insurance`,
      label: "Open insurance",
    };
  }
  if (/practice area|specializ|your practice in this area/.test(lower)) {
    return {
      text,
      href: `${SECTION}practice-areas`,
      label: "Open practice areas",
    };
  }
  if (/headline|biograph|about you|photo/.test(lower)) {
    return { text, href: `${SECTION}about`, label: "Open about you" };
  }
  return { text, href: `${SECTION}review`, label: "Open your application" };
}

// The latest request's items (its "Please:" lines, else the whole message
// as one item), each placed; at most 12, as the composer allows.
export function informationItemsOf(
  requests: readonly {
    readonly requestedAt: string;
    readonly message: string;
  }[],
  licences: readonly ClaimRef[],
  policies: readonly ClaimRef[],
): readonly InformationItem[] {
  const latest = [...requests].sort((a, b) =>
    a.requestedAt < b.requestedAt ? 1 : -1,
  )[0];
  if (latest === undefined) {
    return [];
  }
  const lines = latest.message.split("\n").map((line) => line.trim());
  const listed = lines
    .filter((line) => line.startsWith("- "))
    .map((line) => line.slice(2).trim())
    .filter((line) => line !== "");
  const items =
    listed.length > 0
      ? listed
      : [latest.message.replace(/\s+/g, " ").trim()].filter(
          (line) => line !== "",
        );
  return Object.freeze(
    items
      .slice(0, 12)
      .map((text) => Object.freeze(placed(text, licences, policies))),
  );
}
