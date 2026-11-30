import type { Metadata } from "next";
import type { ReactNode } from "react";

import { AppearancePreviewLoader } from "../src/presentation/appearance/preview-loader.tsx";
import "./globals.css";

// DEV-001 pass 6 (PASS6-SPEC §4 row 33): the Rosuno mark as the favicon, a
// same-origin SVG with presentation attributes only.
export const metadata: Metadata = {
  title: "Rosuno",
  icons: { icon: [{ url: "/favicon.svg", type: "image/svg+xml" }] },
};

// Root layout shared by every route and boundary. DEV-001 website and
// appearance studio: the published appearance stylesheet is a constant
// same-origin link (React places it in the head); it is empty until a
// version is published, and the layout reads no data. The preview loader is
// a client component that renders nothing; it acts only in the studio's
// preview mode, for an editor the server confirms.
export default function RootLayout({
  children,
}: {
  readonly children: ReactNode;
}) {
  return (
    <html lang="en">
      <body>
        <link
          rel="stylesheet"
          href="/appearance/theme.css"
          precedence="rosuno-appearance"
        />
        <AppearancePreviewLoader />
        <main>{children}</main>
      </body>
    </html>
  );
}
