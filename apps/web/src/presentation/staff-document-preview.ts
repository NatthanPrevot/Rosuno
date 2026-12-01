// The staff document preview route's answers (DEV-001 release 5, pass 16c;
// the owner's directive: inline previews of supporting documents in the
// staff review).
//
// Builds the answer of /staff/verification/documents/<resource>/preview from
// injected sources, so the route stays one call and its answers can be
// proved without a server, on the attorney profile photo route's pattern:
// - the step-up gate first (a staff session not confirmed with the
//   authenticator is answered as not found, before anything is read);
// - then the practice-area review's own preview read
//   (previewStaffPracticeAreaDocument: the verified staff member, the
//   document's metadata under the database's policy, the database's own
//   authorization of the exact resource and the bytes checked against the
//   recorded size, digest and type signature);
// - a PNG, JPEG or WebP image is served inline and never stored
//   (private, no-store), with its type from a fixed table, never from the
//   request or the row; next.config.ts adds the sandboxing, no-sniff,
//   no-framing and same-origin resource headers for exactly this path;
// - anything else is 404 with no body, the same answer for a document that
//   does not exist, one the caller may not see, a PDF, an image whose bytes
//   are not what was recorded and a read that failed, so nothing tells
//   whether a document exists.
// Nothing here logs, reads a cookie itself or sees a credential; the route
// writes one log line with the fixed outcome only when a read failed.

import { isUuid } from "../application/professional-records.ts";
import {
  previewStaffPracticeAreaDocument,
  type StaffDocumentPreview,
  type StaffPracticeAreaSources,
} from "../application/staff-practice-areas.ts";

export const PREVIEW_CACHE_CONTROL = "no-store, private";

const IMAGE_TYPES: Readonly<Record<string, string>> = Object.freeze({
  "image/png": "image/png",
  "image/jpeg": "image/jpeg",
  "image/webp": "image/webp",
});

// The preview's address for one document (a path on this site), or null
// for anything but a canonical resource id.
export function staffDocumentPreviewPath(resourceId: unknown): string | null {
  return isUuid(resourceId)
    ? `/staff/verification/documents/${resourceId}/preview`
    : null;
}

// A supporting document's same-origin preview address for its tile (the
// route decides access again and serves only a PNG, JPEG or WebP image whose
// bytes are what was recorded), for a document stored and available; the
// tile previews only an image type and shows anything else as a tile.
export function previewSrcOf(document: {
  readonly resourceId: string;
  readonly available?: boolean | null;
}): string | null {
  return document.available === true
    ? staffDocumentPreviewPath(document.resourceId)
    : null;
}

export type PreviewOutcome = "served" | "not_found" | "unavailable";

export type PreviewAnswer = {
  readonly response: Response;
  readonly outcome: PreviewOutcome;
};

function notFound(outcome: PreviewOutcome): PreviewAnswer {
  return {
    response: new Response(null, {
      status: 404,
      headers: { "cache-control": PREVIEW_CACHE_CONTROL },
    }),
    outcome,
  };
}

export async function staffDocumentPreview(
  resource: unknown,
  steppedUp: () => Promise<boolean>,
  sources: StaffPracticeAreaSources,
  preview: (
    sources: StaffPracticeAreaSources,
    resourceId: unknown,
  ) => Promise<StaffDocumentPreview> = previewStaffPracticeAreaDocument,
): Promise<PreviewAnswer> {
  try {
    if (!isUuid(resource)) {
      return notFound("not_found");
    }
    if ((await steppedUp()) !== true) {
      return notFound("not_found");
    }
    const view = await preview(sources, resource);
    if (view.status !== "ready") {
      return notFound(
        view.status === "unavailable" ? "unavailable" : "not_found",
      );
    }
    const type = IMAGE_TYPES[view.mediaType];
    if (type === undefined) {
      return notFound("not_found");
    }
    const body = new Uint8Array(view.bytes.byteLength);
    body.set(view.bytes);
    return {
      response: new Response(body.buffer, {
        status: 200,
        headers: {
          "content-type": type,
          "content-length": String(body.byteLength),
          "content-disposition": "inline",
          "cache-control": PREVIEW_CACHE_CONTROL,
        },
      }),
      outcome: "served",
    };
  } catch {
    return notFound("unavailable");
  }
}
