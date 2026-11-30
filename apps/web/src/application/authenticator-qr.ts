// The authenticator setup's QR code as a grid of modules (DEV-001 release 4).
//
// The identity provider draws the setup link's QR code as an SVG document
// (a data URL of one <rect> per module, black or white, each with an inline
// style) that this application's Content-Security-Policy would refuse to
// show as an image (img-src 'self') or as markup (style-src 'self'). The
// server reads that document here, strictly, into numbers only: the side
// of the square grid and the positions of its dark modules. The browser then
// draws its own <svg> from those numbers with presentation attributes, so no
// provider markup, style, link or text ever reaches the page.
//
// The reader accepts exactly the provider's shape and nothing else: an
// optional XML declaration and short comments, one <svg> element with only
// its size and namespace attributes, square <rect> modules of one size, each
// filled black or white and placed on that grid, and the closing tag. Every
// grid cell must be drawn exactly once, and the grid must be the size of a
// QR code (21 to 177 modules a side, in steps of 4). Anything else (another
// element or attribute, a script, a link, an unexpected value or size)
// answers null, and the page then offers the setup key alone. Nothing here
// decodes the code or reads the setup key: the grid is only redrawn.

export type QrModules = {
  // Modules per side.
  readonly size: number;
  // The dark modules, as row * size + column, in increasing order.
  readonly dark: readonly number[];
};

const DATA_URL_PREFIX = "data:image/svg+xml;utf-8,";
// The largest QR code drawn this way, with room for its markup.
const MAX_DOCUMENT_LENGTH = 4_000_000;
const MIN_SIDE = 21;
const MAX_SIDE = 177;
const MAX_BLOCK = 64;

const SVG_NAMESPACE = "http://www.w3.org/2000/svg";
const XLINK_NAMESPACE = "http://www.w3.org/1999/xlink";

const WHITESPACE = /\s*/y;
const DECLARATION = /<\?xml version="1\.0"(?: encoding="(?:UTF|utf)-8")?\?>/y;
const COMMENT = /<!--[ A-Za-z0-9.,:()-]{0,120}-->/y;
const SVG_OPEN = /<svg((?:\s+[A-Za-z:]+="[^"<>&]*")*)\s*>/y;
const RECT = /<rect((?:\s+[A-Za-z:-]+="[^"<>&]*")*)\s*\/>/y;
const SVG_CLOSE = /<\/svg>/y;
const ATTRIBUTE = /\s+([A-Za-z:-]+)="([^"<>&]*)"/g;
const INTEGER = /^(?:0|[1-9][0-9]{0,5})$/;

const DARK_FILLS = Object.freeze(["black", "#000", "#000000"]);
const LIGHT_FILLS = Object.freeze(["white", "#fff", "#ffffff"]);
const STYLE_FILL =
  /^fill:(black|white|#000|#fff|#000000|#ffffff);stroke:none;?$/;

// The attributes of one tag, each name at most once and from the allowed
// set, or null.
function attributesOf(
  text: string,
  allowed: readonly string[],
): ReadonlyMap<string, string> | null {
  const attributes = new Map<string, string>();
  for (const [, name, value] of text.matchAll(ATTRIBUTE)) {
    if (!allowed.includes(name) || attributes.has(name)) {
      return null;
    }
    attributes.set(name, value);
  }
  return attributes;
}

function integerOf(value: string | undefined): number | null {
  return value !== undefined && INTEGER.test(value) ? Number(value) : null;
}

// One module's fill: true for dark, false for light, or null.
function darkOf(attributes: ReadonlyMap<string, string>): boolean | null {
  const style = attributes.get("style");
  const fill = attributes.get("fill");
  if ((style === undefined) === (fill === undefined)) {
    return null;
  }
  const color =
    style === undefined
      ? fill?.toLowerCase()
      : STYLE_FILL.exec(style.toLowerCase())?.[1];
  if (color === undefined) {
    return null;
  }
  if (DARK_FILLS.includes(color)) {
    return true;
  }
  return LIGHT_FILLS.includes(color) ? false : null;
}

type Module = {
  readonly x: number;
  readonly y: number;
  readonly dark: boolean;
};

// The provider's QR code as a module grid, or null for anything else.
export function qrModulesOf(value: unknown): QrModules | null {
  try {
    if (
      typeof value !== "string" ||
      !value.startsWith(DATA_URL_PREFIX) ||
      value.length > MAX_DOCUMENT_LENGTH
    ) {
      return null;
    }
    const text = value.slice(DATA_URL_PREFIX.length);
    let at = 0;
    // Consumes one token at the current position, or answers null.
    const take = (pattern: RegExp): RegExpExecArray | null => {
      WHITESPACE.lastIndex = at;
      WHITESPACE.exec(text);
      pattern.lastIndex = WHITESPACE.lastIndex;
      const match = pattern.exec(text);
      if (match !== null) {
        at = pattern.lastIndex;
      }
      return match;
    };
    take(DECLARATION);
    while (take(COMMENT) !== null) {
      // Short comments before the document element only.
    }
    const open = take(SVG_OPEN);
    const root =
      open === null
        ? null
        : attributesOf(open[1], [
            "width",
            "height",
            "xmlns",
            "xmlns:xlink",
            "version",
          ]);
    const width = integerOf(root?.get("width"));
    if (
      root === null ||
      root.get("xmlns") !== SVG_NAMESPACE ||
      (root.has("xmlns:xlink") &&
        root.get("xmlns:xlink") !== XLINK_NAMESPACE) ||
      (root.has("version") && root.get("version") !== "1.1") ||
      width === null ||
      width === 0 ||
      integerOf(root.get("height")) !== width
    ) {
      return null;
    }
    const modules: Module[] = [];
    let block: number | null = null;
    for (;;) {
      const rect = take(RECT);
      if (rect === null) {
        break;
      }
      if (modules.length >= MAX_SIDE * MAX_SIDE) {
        return null;
      }
      const attributes = attributesOf(rect[1], [
        "x",
        "y",
        "width",
        "height",
        "style",
        "fill",
      ]);
      if (attributes === null) {
        return null;
      }
      const x = integerOf(attributes.get("x"));
      const y = integerOf(attributes.get("y"));
      const w = integerOf(attributes.get("width"));
      const h = integerOf(attributes.get("height"));
      const dark = darkOf(attributes);
      if (
        x === null ||
        y === null ||
        w === null ||
        h === null ||
        dark === null ||
        w !== h ||
        w < 1 ||
        w > MAX_BLOCK ||
        (block !== null && w !== block) ||
        x % w !== 0 ||
        y % w !== 0 ||
        x + w > width ||
        y + w > width
      ) {
        return null;
      }
      block = w;
      modules.push({ x: x / w, y: y / w, dark });
    }
    if (take(SVG_CLOSE) === null) {
      return null;
    }
    WHITESPACE.lastIndex = at;
    WHITESPACE.exec(text);
    if (WHITESPACE.lastIndex !== text.length || modules.length === 0) {
      return null;
    }
    const left = Math.min(...modules.map((m) => m.x));
    const top = Math.min(...modules.map((m) => m.y));
    const size = Math.max(...modules.map((m) => m.x)) - left + 1;
    if (
      Math.max(...modules.map((m) => m.y)) - top + 1 !== size ||
      size < MIN_SIDE ||
      size > MAX_SIDE ||
      (size - MIN_SIDE) % 4 !== 0 ||
      modules.length !== size * size
    ) {
      return null;
    }
    // Every cell exactly once.
    const seen = new Uint8Array(size * size);
    const dark: number[] = [];
    for (const module of modules) {
      const index = (module.y - top) * size + (module.x - left);
      if (seen[index] === 1) {
        return null;
      }
      seen[index] = 1;
      if (module.dark) {
        dark.push(index);
      }
    }
    dark.sort((a, b) => a - b);
    return Object.freeze({ size, dark: Object.freeze(dark) });
  } catch {
    return null;
  }
}

// Whether a value is a module grid this module could have produced: used by
// the browser before it draws one.
export function isQrModules(value: unknown): value is QrModules {
  if (value === null || typeof value !== "object") {
    return false;
  }
  const { size, dark } = value as { size?: unknown; dark?: unknown };
  if (
    typeof size !== "number" ||
    !Number.isInteger(size) ||
    size < MIN_SIDE ||
    size > MAX_SIDE ||
    (size - MIN_SIDE) % 4 !== 0 ||
    !Array.isArray(dark) ||
    dark.length > size * size
  ) {
    return false;
  }
  let previous = -1;
  for (const index of dark as readonly unknown[]) {
    if (
      typeof index !== "number" ||
      !Number.isInteger(index) ||
      index <= previous ||
      index >= size * size
    ) {
      return false;
    }
    previous = index;
  }
  return true;
}
