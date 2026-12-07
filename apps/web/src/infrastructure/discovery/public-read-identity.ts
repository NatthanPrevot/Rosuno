// DEV-001 release 6 pass 18g (owner decision #57,
// DEC-20261206-RECOVERY-CHANNELS-AND-PUBLIC-READ-LIMITS): the two request
// headers the website's server sends with its own database requests so the
// database's public read limit counts each visitor, not the hosting's few
// addresses that every visitor's reads come from.
//
// x-rosuno-site-key is the database's own random site key, read through the
// privileged site key port (public_read_site_key, service_role only) and
// held in this process's memory, re-read every SITE_KEY_TTL_MS.
// x-rosuno-visitor is the HMAC-SHA-256, keyed by the site key, of the
// visitor's counted address key (addressRateKeyOf: an IPv4 address as it is,
// an IPv6 address by its /64 prefix) as the trusted ingress establishes it
// (never a header the visitor chooses), so the address itself never leaves
// the server. With the key but no trusted address only the key is sent, and
// the database counts that request in its one server bucket (a high limit;
// the website's own page limit has already applied).
//
// DEV-001 release 6 pass 18h: a failed key read never collapses the site
// into one bucket for long. The key is generated once inside the database
// and never changes, so a failed re-read keeps the key already held; only
// before any key was ever read does a failure leave the headers empty (the
// database then counts the server's own address under its direct-caller
// rule), and the read is retried after FAILED_READ_TTL_MS (five seconds),
// not a minute. Neither value is logged, stored, or sent to a browser.

import { createHmac } from "node:crypto";

import { addressRateKeyOf } from "../../application/request-rate-limit.ts";
import { trustedClientAddress } from "../identity/trusted-ingress.ts";

export const SITE_KEY_TTL_MS = 10 * 60_000;
export const FAILED_READ_TTL_MS = 5_000;

const SITE_KEY = /^[0-9a-f]{64}$/;

export type PublicReadHeaders = Readonly<Record<string, string>>;

type Sources = {
  readonly readSiteKey: () => Promise<string | null>;
  readonly visitorAddress: () => Promise<string | null>;
  readonly now?: () => number;
};

const NONE: PublicReadHeaders = Object.freeze({});

// The visitor value of one trusted address: the HMAC of its counted key.
export function visitorDigestOf(siteKey: string, address: string): string {
  return createHmac("sha256", siteKey)
    .update(addressRateKeyOf(address), "utf8")
    .digest("hex");
}

export function createPublicReadHeaders(sources: Sources) {
  const now = sources.now ?? Date.now;
  let cached: { readonly key: string | null; readonly until: number } | null =
    null;
  let pending: Promise<string | null> | null = null;

  const siteKey = async (): Promise<string | null> => {
    if (cached !== null && now() < cached.until) {
      return cached.key;
    }
    if (pending === null) {
      pending = (async () => {
        let key: string | null = null;
        try {
          const read = await sources.readSiteKey();
          key = typeof read === "string" && SITE_KEY.test(read) ? read : null;
        } catch {
          key = null;
        }
        // A failed re-read keeps the key already held (it never changes)
        // and is retried soon.
        cached =
          key === null
            ? { key: cached?.key ?? null, until: now() + FAILED_READ_TTL_MS }
            : { key, until: now() + SITE_KEY_TTL_MS };
        key = cached.key;
        pending = null;
        return key;
      })();
    }
    return pending;
  };

  return async (): Promise<PublicReadHeaders> => {
    try {
      const key = await siteKey();
      if (key === null) {
        return NONE;
      }
      const address = await sources.visitorAddress();
      const headers: Record<string, string> = { "x-rosuno-site-key": key };
      if (address !== null) {
        headers["x-rosuno-visitor"] = visitorDigestOf(key, address);
      }
      return Object.freeze(headers);
    } catch {
      return NONE;
    }
  };
}

async function readSiteKeyOnce(): Promise<string | null> {
  const { createPublicReadSiteKeyPort } =
    await import("../identity/registration-provisioning.ts");
  const port = await createPublicReadSiteKeyPort();
  return port === null ? null : port.read();
}

// The one process-wide source the request-scoped server client uses.
export const publicReadHeaders = createPublicReadHeaders({
  readSiteKey: readSiteKeyOnce,
  visitorAddress: trustedClientAddress,
});
