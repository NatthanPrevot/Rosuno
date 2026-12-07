// DEV-001 release 6 pass 18g (owner decision #57,
// DEC-20261206-RECOVERY-CHANNELS-AND-PUBLIC-READ-LIMITS): the two request
// headers the website's server sends with its own database requests so the
// database's public read limit counts each visitor, not the hosting's few
// addresses that every visitor's reads come from.
//
// x-rosuno-site-key is the database's own random site key, read through the
// privileged site key port (public_read_site_key, service_role only) and
// held in this process's memory for SITE_KEY_TTL_MS (a failed read is
// retried after FAILED_READ_TTL_MS). x-rosuno-visitor is the HMAC-SHA-256,
// keyed by the site key, of the visitor's address as the trusted ingress
// establishes it (never a header the visitor chooses), so the address itself
// never leaves the server. Without the site key nothing is sent (the
// database then counts the server's own address, its direct-caller rule);
// with the key but no trusted address only the key is sent, and the
// database does not count that request (the website's own page limit has
// already applied). Neither value is logged, stored, or sent to a browser.

import { createHmac } from "node:crypto";

import { trustedClientAddress } from "../identity/trusted-ingress.ts";

export const SITE_KEY_TTL_MS = 10 * 60_000;
export const FAILED_READ_TTL_MS = 60_000;

const SITE_KEY = /^[0-9a-f]{64}$/;

export type PublicReadHeaders = Readonly<Record<string, string>>;

type Sources = {
  readonly readSiteKey: () => Promise<string | null>;
  readonly visitorAddress: () => Promise<string | null>;
  readonly now?: () => number;
};

const NONE: PublicReadHeaders = Object.freeze({});

export function visitorDigestOf(siteKey: string, address: string): string {
  return createHmac("sha256", siteKey).update(address, "utf8").digest("hex");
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
        cached = {
          key,
          until: now() + (key === null ? FAILED_READ_TTL_MS : SITE_KEY_TTL_MS),
        };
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
