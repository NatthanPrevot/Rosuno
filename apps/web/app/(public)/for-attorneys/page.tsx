// Public page: For attorneys (MVP-001 S5; MBS section 18.1). DEV-001 release 6
// (pass 17b2; decision register row 37, the owner's words: "Adopt the
// established UI/UX reference marketing copy wherever it is accurate,
// consistent with Rosuno's positioning and supported by actual
// functionality. Improve wording where justified."): the approved copy of
// the owner's UI/UX design (src/presentation/public-pages.tsx), which
// replaces the fail-closed "not yet available" statement this page showed
// under MVP-001 Packet rule 11 until the content was approved.
//
// A fixed public page, the same for everyone: it reads nothing from the
// request and decides nothing; where the copy needs the counsel's text, the
// design's placeholder marks it.

import type { Metadata } from "next";

import { ForAttorneysContent } from "../../../src/presentation/public-pages.tsx";

export const metadata: Metadata = {
  title: "For attorneys",
};

export default function ForAttorneysPage() {
  return <ForAttorneysContent />;
}
