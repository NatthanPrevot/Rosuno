// Server-only reader of one signed storage address (DEV-001 release 5,
// pass 16c: a supporting document previewed inline for staff).
//
// The staff preview route serves a document's bytes from this site, because
// the page's content security policy admits images from its own origin only.
// The bytes are read only through the address the protected storage port
// signed after the database authorized the exact resource for the caller
// (the download's own path, audited): this module never sees a storage
// credential or client, never builds an address, and reads nothing it was
// not handed. It accepts exactly the shape the storage port issues: the
// configured Supabase project origin (a hosted project's HTTPS origin or the
// local stack's loopback origin, as next.config.ts admits for media), the
// signing path of the one private bucket at the resource's own object path,
// and one token, nothing else (no download flag, credentials or fragment).
// The read follows no redirect, stores nothing, is bounded in time and stops
// as soon as more bytes arrive than the caller allows. A refused address or
// a failed, slow or oversized read answers null and writes one log line
// naming only how it failed: never an id, an address, a token or bytes.

import { withinDeadline } from "../../application/professional-identity.ts";
import {
  objectPathOf,
  PROTECTED_BUCKET,
  RESOURCE_BYTE_CEILING,
} from "../../application/protected-resources.ts";
import type { SignedContentReader } from "../../application/staff-practice-areas.ts";
import { logRequestEvent } from "../observability/request-log.ts";

const SUPABASE_ORIGIN =
  /^(?:https:\/\/[a-z]{20}\.supabase\.co|http:\/\/(?:127\.0\.0\.1|localhost):54321)$/;
const SIGNATURE_TEXT = /^[A-Za-z0-9._-]{1,4096}$/;

// Reading up to the byte ceiling may take longer than an ordinary call.
export const SIGNED_CONTENT_DEADLINE_MS = 20_000;

export type SignedContentEnvironment = {
  readonly NEXT_PUBLIC_SUPABASE_URL?: string | undefined;
};

export type ContentFetch = (
  input: string,
  init: RequestInit,
) => Promise<Response>;

// The signed address, when it is exactly one the storage port issues for
// this resource on the configured origin; null otherwise.
export function signedAddressFor(
  url: unknown,
  resourceId: unknown,
  configuredUrl: unknown,
): URL | null {
  if (typeof url !== "string" || typeof configuredUrl !== "string") {
    return null;
  }
  const origin = configuredUrl.replace(/\/$/, "");
  const path = objectPathOf(resourceId);
  if (!SUPABASE_ORIGIN.test(origin) || path === null) {
    return null;
  }
  let address: URL;
  try {
    address = new URL(url);
  } catch {
    return null;
  }
  const keys = [...address.searchParams.keys()];
  const signature = address.searchParams.get("token");
  return address.origin === origin &&
    address.username === "" &&
    address.password === "" &&
    address.hash === "" &&
    address.pathname ===
      `/storage/v1/object/sign/${PROTECTED_BUCKET}/${path}` &&
    keys.length === 1 &&
    keys[0] === "token" &&
    signature !== null &&
    SIGNATURE_TEXT.test(signature)
    ? address
    : null;
}

// At most maxBytes of a response body: null when the declared length or
// the bytes that arrive are more than that (the read stops at once).
export async function boundedBytes(
  response: Response,
  maxBytes: number,
): Promise<Uint8Array | null> {
  const declared = response.headers.get("content-length");
  if (
    declared !== null &&
    (!/^\d{1,10}$/.test(declared) || Number(declared) > maxBytes)
  ) {
    return null;
  }
  if (response.body === null) {
    return null;
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

export function createSignedContentSource(
  environment: SignedContentEnvironment = {
    NEXT_PUBLIC_SUPABASE_URL: process.env.NEXT_PUBLIC_SUPABASE_URL,
  },
  fetcher: ContentFetch = (input, init) => fetch(input, init),
  deadlineMs: number = SIGNED_CONTENT_DEADLINE_MS,
): () => Promise<SignedContentReader | null> {
  if (!Number.isSafeInteger(deadlineMs) || deadlineMs < 1) {
    throw new Error("invalid signed content deadline");
  }
  return async () =>
    Object.freeze({
      read: async (url: string, resourceId: string, maxBytes: number) => {
        if (
          !Number.isSafeInteger(maxBytes) ||
          maxBytes < 1 ||
          maxBytes > RESOURCE_BYTE_CEILING
        ) {
          return null;
        }
        const address = signedAddressFor(
          url,
          resourceId,
          environment.NEXT_PUBLIC_SUPABASE_URL,
        );
        if (address === null) {
          await logRequestEvent("warn", "signed_content.read_failed", {
            outcome: "refused",
          });
          return null;
        }
        const controller = new AbortController();
        const bytes = await withinDeadline<Uint8Array | null>(
          async () => {
            try {
              const response = await fetcher(address.href, {
                method: "GET",
                redirect: "error",
                cache: "no-store",
                credentials: "omit",
                signal: controller.signal,
              });
              return response.status === 200
                ? await boundedBytes(response, maxBytes)
                : null;
            } catch {
              return null;
            }
          },
          null,
          deadlineMs,
        );
        if (bytes === null) {
          controller.abort();
          await logRequestEvent("warn", "signed_content.read_failed", {
            outcome: "failed",
          });
        }
        return bytes;
      },
    } satisfies SignedContentReader);
}
