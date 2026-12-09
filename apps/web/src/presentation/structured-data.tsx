// One schema.org JSON-LD block (DEV-001). The text is built by the structured
// data module, which escapes everything that could end the script element
// (React draws a script's text as it is); nothing but that text is drawn.

import { jsonLdText, type JsonLd } from "../application/structured-data.ts";

export function StructuredData({ data }: { readonly data: JsonLd | null }) {
  if (data === null) {
    return null;
  }
  return <script type="application/ld+json">{jsonLdText(data)}</script>;
}
