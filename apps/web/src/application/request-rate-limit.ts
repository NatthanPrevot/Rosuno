// DEV-001 release 6 pass 18g (owner decision #57,
// DEC-20261206-RECOVERY-CHANNELS-AND-PUBLIC-READ-LIMITS): a fixed-window
// request counter held in this server process's memory, for the website's
// own limit on its public discovery pages (the database limits every public
// read itself as well; this only answers an abusive burst before the
// database is asked).
//
// One window of windowMs per key; the first limit requests of a window are
// admitted and every further one is refused until the window ends, with the
// whole seconds left to wait. Memory is bounded without ever scanning the
// keys: windows are held in two generations (the newer one takes every new
// window, the older one is only read), each holding at most half of maxKeys
// (at least one). When the newer generation is full, or has been the newer
// one for a whole window (every window of the older one has then ended), the
// older one is dropped whole and the newer one becomes the older: constant
// work per request. A flood of distinct keys can therefore never grow the
// process, it can only make earlier keys start again (the database's own
// limit still applies to whatever this lets through). The clock is injected
// so the windows can be tested without waiting. Nothing is persisted or
// logged.
//
// DEV-001 release 6 pass 18h: addressRateKeyOf turns a client address into
// the key it is counted under: an IPv4 address as it is, an IPv6 address by
// its /64 prefix (one subscriber's network, which can otherwise hold
// countless addresses), an IPv4-mapped IPv6 address as its IPv4 address.

export type RateDecision =
  | { readonly admitted: true }
  | { readonly admitted: false; readonly retryAfterSeconds: number };

export type RateLimiter = {
  readonly admit: (key: string) => RateDecision;
};

export type RateLimiterSettings = {
  readonly limit: number;
  readonly windowMs: number;
  readonly maxKeys: number;
  readonly now?: () => number;
};

const ADMITTED: RateDecision = Object.freeze({ admitted: true });

type Window = { start: number; count: number };

function isPositiveWhole(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 1;
}

export type FixedWindowLimiter = RateLimiter & {
  // The windows held now (both generations; a key read from the older
  // generation and renewed in the newer one is held twice until the older
  // one is dropped).
  readonly heldWindows: () => number;
};

export function createFixedWindowLimiter(
  settings: RateLimiterSettings,
): FixedWindowLimiter {
  const { limit, windowMs, maxKeys } = settings;
  if (
    !isPositiveWhole(limit) ||
    !isPositiveWhole(windowMs) ||
    !isPositiveWhole(maxKeys)
  ) {
    throw new TypeError("positive whole-number limiter settings are required");
  }
  const now = settings.now ?? Date.now;
  const generationSize = Math.max(1, Math.floor(maxKeys / 2));
  let newer = new Map<string, Window>();
  let older = new Map<string, Window>();
  let newerSince = now();

  // The older generation is dropped whole; constant work.
  const rotate = (at: number) => {
    older = newer;
    newer = new Map<string, Window>();
    newerSince = at;
  };

  return Object.freeze({
    admit: (key: string): RateDecision => {
      const at = now();
      if (at - newerSince >= windowMs) {
        rotate(at);
      }
      const current = newer.get(key) ?? older.get(key);
      if (current !== undefined && at - current.start < windowMs) {
        if (current.count >= limit) {
          return Object.freeze({
            admitted: false,
            retryAfterSeconds: Math.max(
              1,
              Math.ceil((current.start + windowMs - at) / 1000),
            ),
          });
        }
        current.count += 1;
        return ADMITTED;
      }
      // A new window (or an ended one renewed) goes to the newer generation.
      if (!newer.has(key) && newer.size >= generationSize) {
        rotate(at);
      }
      newer.set(key, { start: at, count: 1 });
      return ADMITTED;
    },
    heldWindows: () => newer.size + older.size,
  });
}

// ---------------------------------------------------------------------------
// The counted key of a client address
// ---------------------------------------------------------------------------

const IPV4 =
  /^(?:(?:25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9]?[0-9])\.){3}(?:25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9]?[0-9])$/;
const HEXTET = /^[0-9a-f]{1,4}$/;

// The eight 16-bit groups of an IPv6 literal (with :: compression and an
// IPv4 tail), or null.
function ipv6Groups(text: string): number[] | null {
  const halves = text.split("::");
  if (halves.length > 2) {
    return null;
  }
  const partsOf = (half: string): string[] | null =>
    half === "" ? [] : half.split(":");
  const head = partsOf(halves[0]);
  const tail = halves.length === 2 ? partsOf(halves[1]) : [];
  if (head === null || tail === null) {
    return null;
  }
  const words: number[] = [];
  const all = [...head, ...(halves.length === 2 ? ["::"] : []), ...tail];
  for (let i = 0; i < all.length; i += 1) {
    const part = all[i];
    if (part === "::") {
      words.push(-1);
    } else if (i === all.length - 1 && part.includes(".")) {
      if (!IPV4.test(part)) {
        return null;
      }
      const [a, b, c, d] = part.split(".").map(Number);
      words.push(a * 256 + b, c * 256 + d);
    } else if (HEXTET.test(part)) {
      words.push(Number.parseInt(part, 16));
    } else {
      return null;
    }
  }
  const gap = words.indexOf(-1);
  const explicit = words.filter((w) => w !== -1);
  if (gap === -1) {
    return explicit.length === 8 ? explicit : null;
  }
  if (explicit.length > 7) {
    return null;
  }
  const filler = new Array<number>(8 - explicit.length).fill(0);
  const before = words.slice(0, gap);
  const after = words.slice(gap + 1);
  return [...before, ...filler, ...after];
}

// The key a client address is counted under: an IPv4 address unchanged; an
// IPv6 address as its /64 network ("2001:db8:0:0::/64"); an IPv4-mapped IPv6
// address (::ffff:a.b.c.d) as its IPv4 address. Anything that is not an
// address literal is counted under its own lower-case text (it is never
// dropped from counting).
export function addressRateKeyOf(address: string): string {
  const text = address.trim().toLowerCase();
  if (!text.includes(":")) {
    return text;
  }
  const groups = ipv6Groups(text);
  if (groups === null) {
    return text;
  }
  if (groups.slice(0, 5).every((g) => g === 0) && groups[5] === 0xffff) {
    return [groups[6] >> 8, groups[6] & 255, groups[7] >> 8, groups[7] & 255]
      .map(String)
      .join(".");
  }
  return `${groups
    .slice(0, 4)
    .map((g) => g.toString(16))
    .join(":")}::/64`;
}
