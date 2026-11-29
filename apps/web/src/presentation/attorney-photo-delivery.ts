// The attorney profile photo route's answers (DEV-001 pass 5, Feature 4).
//
// Builds the answer of /attorneys/<attorney>/photo/<sha256>.<png|jpg|webp>
// from injected sources, so the route stays one call and its answers can be
// proved without a server:
// - a photo the database answers as public (published, and the attorney is
//   publicly listed): cached privately and revalidated on every load
//   (private, no-cache) with a strong ETag of its digest, so a removal,
//   rejection or delisting takes effect on the next load; a matching
//   If-None-Match answers 304;
// - a photo the database answers as private (its owner, or a reviewer who
//   may see the profile): never stored (private, no-store);
// - anything else not found, and a failed read 503.
// The image type comes from a fixed table, never from the request or the
// row; next.config.ts adds the sandboxing, no-sniff, no-framing and
// same-origin resource headers. Nothing here logs, reads a cookie itself or
// sees a credential; the route writes one log line with the fixed outcome
// only when the read is unavailable.

import {
  readAttorneyPhoto,
  type AttorneyPhotoSources,
} from "../application/attorney-photo.ts";

const REVALIDATE = "private, no-cache";
const NO_STORE = "private, no-store";
const IMAGE_TYPES: Readonly<Record<string, string>> = Object.freeze({
  "image/png": "image/png",
  "image/jpeg": "image/jpeg",
  "image/webp": "image/webp",
});

export type PhotoOutcome =
  "served" | "not_modified" | "not_found" | "unavailable";

export type PhotoAnswer = {
  readonly response: Response;
  readonly outcome: PhotoOutcome;
};

function empty(status: number, outcome: PhotoOutcome): PhotoAnswer {
  return {
    response: new Response(null, {
      status,
      headers: { "cache-control": NO_STORE },
    }),
    outcome,
  };
}

// If-None-Match (weak comparison, as RFC 9110 asks for it).
function notModified(request: Request, etag: string): boolean {
  const header = request.headers.get("if-none-match");
  if (header === null) {
    return false;
  }
  return header
    .split(",")
    .map((tag) => tag.trim().replace(/^W\//, ""))
    .some((tag) => tag === etag || tag === "*");
}

export async function attorneyPhoto(
  request: Request,
  attorney: unknown,
  asset: unknown,
  sources: Pick<AttorneyPhotoSources, "reads">,
): Promise<PhotoAnswer> {
  try {
    const view = await readAttorneyPhoto(sources, attorney, asset);
    if (view.status === "not-found") {
      return empty(404, "not_found");
    }
    if (view.status !== "ready") {
      return empty(503, "unavailable");
    }
    const type = IMAGE_TYPES[view.mediaType];
    if (type === undefined) {
      return empty(404, "not_found");
    }
    const etag = `"${view.sha256}"`;
    const cached: Readonly<Record<string, string>> =
      view.cacheClass === "public"
        ? { "cache-control": REVALIDATE, etag }
        : { "cache-control": NO_STORE };
    if (view.cacheClass === "public" && notModified(request, etag)) {
      return {
        response: new Response(null, { status: 304, headers: cached }),
        outcome: "not_modified",
      };
    }
    const body = new Uint8Array(view.bytes.byteLength);
    body.set(view.bytes);
    return {
      response: new Response(body.buffer, {
        status: 200,
        headers: {
          "content-type": type,
          "content-length": String(body.byteLength),
          ...cached,
        },
      }),
      outcome: "served",
    };
  } catch {
    return empty(503, "unavailable");
  }
}
