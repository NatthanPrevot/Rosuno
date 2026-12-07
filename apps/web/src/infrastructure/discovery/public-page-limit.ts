// DEV-001 release 6 pass 18g (owner decision #57,
// DEC-20261206-RECOVERY-CHANNELS-AND-PUBLIC-READ-LIMITS): the website's own
// automatic limit on its public discovery pages, applied by the proxy before
// anything else is asked of the database.
//
// Counted: the directory (/find-an-attorney), the selection page
// (/find-an-attorney/select), an attorney's profile (/attorneys/<id>) and
// its start times (/attorneys/<id>/starts), every method, per visitor
// address as the trusted ingress establishes it (the fourth
// X-Forwarded-For entry from the right on the Replit edge; never a header
// the visitor chooses), an IPv6 address by its /64 prefix (DEV-001 release
// 6 pass 18h: addressRateKeyOf). PUBLIC_PAGE_LIMIT requests a minute (an engineering
// default, far above a person's browsing: each instant filter, calendar move
// or profile is one request, and links prefetch only on intent) in this
// server process's memory; photos, stylesheets and every other path are not
// counted here. Over the limit the request is answered 429 Too Many Requests
// with Retry-After and is not passed on: JSON for the start times (the
// booking panel then shows its usual unavailable note), a short plain page
// otherwise. Without a trusted address nothing is counted here (the
// database's own limit still applies), so a topology change can never shut
// visitors out. Nothing is logged or stored.

import {
  addressRateKeyOf,
  createFixedWindowLimiter,
  type RateLimiter,
} from "../../application/request-rate-limit.ts";
import { trustedClientAddressOf } from "../identity/trusted-ingress.ts";

export const PUBLIC_PAGE_LIMIT = 180;
export const PUBLIC_PAGE_WINDOW_MS = 60_000;
export const PUBLIC_PAGE_MAX_KEYS = 20_000;

const COUNTED_PAGE = /^\/(?:find-an-attorney(?:\/select)?|attorneys\/[^/]+)$/;
const COUNTED_STARTS = /^\/attorneys\/[^/]+\/starts$/;

type LimitedRequest = {
  readonly nextUrl: { readonly pathname: string };
  readonly headers: { get(name: string): string | null };
};

const PAGE_BODY =
  '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>Please wait a moment</title></head><body><main><h1>Please wait a moment</h1><p>We received a lot of requests from your connection in a short time. Please wait a minute, then try again.</p></main></body></html>';

function pathOf(pathname: string): string {
  return pathname.length > 1 && pathname.endsWith("/")
    ? pathname.slice(0, -1)
    : pathname;
}

export function createPublicPageLimit(limiter: RateLimiter) {
  return (request: LimitedRequest): Response | null => {
    const path = pathOf(request.nextUrl.pathname);
    const starts = COUNTED_STARTS.test(path);
    if (!starts && !COUNTED_PAGE.test(path)) {
      return null;
    }
    const address = trustedClientAddressOf(
      request.headers.get("x-forwarded-for"),
    );
    if (address === null) {
      return null;
    }
    const decision = limiter.admit(addressRateKeyOf(address));
    if (decision.admitted) {
      return null;
    }
    const headers = {
      "Cache-Control": "no-store",
      "Retry-After": String(decision.retryAfterSeconds),
      "X-Robots-Tag": "noindex",
    };
    return starts
      ? new Response(JSON.stringify({ status: "rate_limited" }), {
          status: 429,
          headers: {
            ...headers,
            "Content-Type": "application/json; charset=utf-8",
          },
        })
      : new Response(PAGE_BODY, {
          status: 429,
          headers: { ...headers, "Content-Type": "text/html; charset=utf-8" },
        });
  };
}

// The one process-wide limit the proxy applies.
export const limitPublicPage = createPublicPageLimit(
  createFixedWindowLimiter({
    limit: PUBLIC_PAGE_LIMIT,
    windowMs: PUBLIC_PAGE_WINDOW_MS,
    maxKeys: PUBLIC_PAGE_MAX_KEYS,
  }),
);
