// A launch gate evaluation's evidence as rows (DEV-001 release 4, pass 15a;
// UX plan package 5: "launch evidence rows"). Staff write a label and a
// value per row; the form posts the same optional JSON object the existing
// evaluation field always took ({"label": "value", ...}), and the server
// checks it exactly as before (an object of at most 8192 bytes). The JSON
// itself is shown only under "Technical details".
//
// Presentation only. Empty rows are left out; a label repeated keeps its
// last value, as a JSON object would.

export type EvidenceRow = { readonly label: string; readonly value: string };

// The JSON object the rows make, or "" when no row has a label.
export function evidenceJsonOf(rows: readonly EvidenceRow[]): string {
  const entries = rows
    .map((row) => [row.label.trim(), row.value.trim()] as const)
    .filter(([label]) => label !== "");
  if (entries.length === 0) {
    return "";
  }
  const object: Record<string, string> = {};
  for (const [label, value] of entries) {
    object[label] = value;
  }
  return JSON.stringify(object);
}

// The rows a stored evidence object reads as (text values only; anything
// else is shown as its JSON text), or none.
export function evidenceRowsOf(json: unknown): EvidenceRow[] {
  if (json === null || typeof json !== "object" || Array.isArray(json)) {
    return [];
  }
  return Object.entries(json as Record<string, unknown>).map(
    ([label, value]) => ({
      label,
      value: typeof value === "string" ? value : JSON.stringify(value),
    }),
  );
}

// The UTF-8 size the server limits the evidence to.
export const EVIDENCE_BYTE_LIMIT = 8192;

export function evidenceBytes(json: string): number {
  return new TextEncoder().encode(json).length;
}
