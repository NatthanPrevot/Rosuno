// A document as a tile, or an image previewed inline (DEV-001 release 5,
// pass 16b; the owner's directive: documents with inline previews in the
// staff review).
//
// Presentation only. The page's content security policy allows images from
// its own origin only (img-src 'self'), no plugin content (object-src
// 'none') and frames for the video provider alone, so:
// - an image is previewed inline only when it is a PNG, JPEG or WebP image
//   AND the caller has a same-origin address for it (a path on this site);
// - everything else, a PDF included and any image served from elsewhere (a
//   storage provider's short-lived download address), is a tile with its
//   name, type and size and the caller's own Open action.
// No document is ever framed or embedded (no iframe, object or embed), and
// nothing is fetched here.
//
// DEV-001 release 5, pass 16c: an image previewed inline is a thumbnail that
// opens a larger preview of the same image in place, without script (a
// disclosure: its summary is the thumbnail, and the open tile shows the
// image at full width under the tile's text), and a link to the image on
// its own. The image is still loaded once, from the same address.

import type { ReactNode } from "react";

export const PREVIEW_IMAGE_TYPES = Object.freeze([
  "image/png",
  "image/jpeg",
  "image/webp",
] as const);

const TYPE_LABELS: Readonly<Record<string, string>> = Object.freeze({
  "application/pdf": "PDF",
  "image/png": "PNG image",
  "image/jpeg": "JPEG image",
  "image/webp": "WebP image",
});

export function documentTypeLabel(mimeType: string | null): string {
  return mimeType !== null && Object.hasOwn(TYPE_LABELS, mimeType)
    ? TYPE_LABELS[mimeType]
    : "Document";
}

export function documentSizeText(bytes: number | null): string | null {
  if (bytes === null || !Number.isSafeInteger(bytes) || bytes < 0) {
    return null;
  }
  if (bytes < 1000) {
    return `${bytes} bytes`;
  }
  return bytes < 1_000_000
    ? `${Math.round(bytes / 1000)} KB`
    : `${(bytes / 1_000_000).toFixed(1)} MB`;
}

// A path on this site: one leading slash, never a protocol-relative or
// absolute address, a backslash or a control character.
export function isSameOriginPath(value: string | null | undefined): boolean {
  return (
    typeof value === "string" &&
    /^\/(?![/\\])[^\s\\]*$/.test(value) &&
    !value.includes("..")
  );
}

// How a document is shown: an inline image only for a previewable image
// type with a same-origin address, else a tile.
export function documentPreviewOf(document: {
  readonly mimeType: string | null;
  readonly sameOriginSrc?: string | null;
}): "image" | "tile" {
  return document.mimeType !== null &&
    (PREVIEW_IMAGE_TYPES as readonly string[]).includes(document.mimeType) &&
    isSameOriginPath(document.sameOriginSrc)
    ? "image"
    : "tile";
}

function FileGlyph({ pdf }: { readonly pdf: boolean }) {
  return (
    <svg
      width="22"
      height="22"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M6 3h8l4 4v14H6z" />
      <path d="M14 3v4h4" />
      {pdf ? <path d="M9 13h6M9 16.5h6" /> : <path d="M9 15l2-2 2 2 2-3" />}
    </svg>
  );
}

export function DocumentTile({
  name,
  mimeType,
  byteSize,
  detail,
  state,
  sameOriginSrc = null,
  action,
}: {
  readonly name: string;
  readonly mimeType: string | null;
  readonly byteSize: number | null;
  // A further line (when it was added), already in words.
  readonly detail?: ReactNode;
  // The document's stored state, when not simply available.
  readonly state?: ReactNode;
  readonly sameOriginSrc?: string | null;
  // The caller's own way to open it (a form or a link).
  readonly action?: ReactNode;
}) {
  const facts = [documentTypeLabel(mimeType), documentSizeText(byteSize)]
    .filter((fact): fact is string => fact !== null)
    .join(" · ");
  const preview = documentPreviewOf({ mimeType, sameOriginSrc });
  return (
    <div className="rz-doc" data-preview={preview}>
      {preview === "image" ? (
        <details className="rz-doc__pv">
          <summary className="rz-doc__pvs">
            <img
              className="rz-doc__img"
              src={sameOriginSrc as string}
              alt={name}
              loading="lazy"
              decoding="async"
            />
            <span className="rz-doc__pvl" data-when="closed">
              Enlarge
            </span>
            <span className="rz-doc__pvl" data-when="open">
              Close the preview
            </span>
          </summary>
          <a
            className="rz-doc__full"
            href={sameOriginSrc as string}
            target="_blank"
            rel="noopener noreferrer"
          >
            Open the image on its own
          </a>
        </details>
      ) : (
        <span className="rz-doc__icon">
          <FileGlyph pdf={mimeType === "application/pdf"} />
        </span>
      )}
      <span className="rz-doc__t">
        <span className="rz-doc__n">{name}</span>
        <span className="rz-doc__f">{facts}</span>
        {detail === undefined ? null : (
          <span className="rz-doc__d">{detail}</span>
        )}
      </span>
      {state === undefined ? null : <span className="rz-doc__s">{state}</span>}
      {action === undefined ? null : (
        <span className="rz-doc__a">{action}</span>
      )}
    </div>
  );
}
