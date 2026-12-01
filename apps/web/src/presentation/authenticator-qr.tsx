// The authenticator setup's QR code (DEV-001 release 4), drawn from the
// module grid the server read strictly from the identity provider's picture
// (src/application/authenticator-qr.ts): one white tile with the code's
// four-module quiet zone and one path of the dark modules, every value an
// SVG geometry or presentation attribute. No inline style and no markup from
// the provider reach the page (the Content-Security-Policy allows neither).
// Presentation only: it reads nothing, keeps no state and needs no client
// directive.

import {
  isQrModules,
  type QrModules,
} from "../application/authenticator-qr.ts";

// The light margin around the code that scanners need, in modules.
const QUIET_ZONE = 4;

// The dark modules as one path: each run of dark modules in a row is one
// rectangle, offset by the quiet zone.
export function qrPathOf(qr: QrModules): string {
  const parts: string[] = [];
  const { dark, size } = qr;
  let index = 0;
  while (index < dark.length) {
    const start = dark[index];
    const row = Math.floor(start / size);
    let run = 1;
    while (
      index + run < dark.length &&
      dark[index + run] === start + run &&
      Math.floor((start + run) / size) === row
    ) {
      run += 1;
    }
    const column = start % size;
    parts.push(`M${column + QUIET_ZONE} ${row + QUIET_ZONE}h${run}v1h-${run}z`);
    index += run;
  }
  return parts.join("");
}

export function AuthenticatorQr({
  qr,
  label,
}: {
  readonly qr: QrModules;
  readonly label: string;
}) {
  if (!isQrModules(qr)) {
    return null;
  }
  const side = qr.size + 2 * QUIET_ZONE;
  return (
    <svg
      className="rz-mfa__qr"
      viewBox={`0 0 ${side} ${side}`}
      role="img"
      aria-label={label}
      shapeRendering="crispEdges"
      focusable="false"
    >
      <rect width={side} height={side} fill="#ffffff" />
      <path d={qrPathOf(qr)} fill="#000000" />
    </svg>
  );
}
