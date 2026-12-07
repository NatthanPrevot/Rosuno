// DEV-001 release 6 pass 18g (owner decision #57,
// DEC-20261206-RECOVERY-CHANNELS-AND-PUBLIC-READ-LIMITS): a fixed-window
// request counter held in this server process's memory, for the website's
// own limit on its public discovery pages (the database limits every public
// read itself as well; this only answers an abusive burst before the
// database is asked).
//
// One window of windowMs per key; the first limit requests of a window are
// admitted and every further one is refused until the window ends, with the
// whole seconds left to wait. Memory is bounded: at most maxKeys keys are
// held; when that is reached the ended windows are dropped, and if every
// window is still open the earliest-held key is dropped (so a flood of distinct
// keys can never grow the process, and the database's own limit still
// applies to whatever this lets through). The clock is injected so the
// windows can be tested without waiting. Nothing is persisted or logged.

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

export function createFixedWindowLimiter(
  settings: RateLimiterSettings,
): RateLimiter {
  const { limit, windowMs, maxKeys } = settings;
  if (
    !isPositiveWhole(limit) ||
    !isPositiveWhole(windowMs) ||
    !isPositiveWhole(maxKeys)
  ) {
    throw new TypeError("positive whole-number limiter settings are required");
  }
  const now = settings.now ?? Date.now;
  let windows = new Map<string, Window>();

  // Purging rebuilds the map from the windows still open; if all of them
  // are, the earliest-held key is left out.
  const makeRoom = (at: number) => {
    const open = new Map<string, Window>();
    for (const [key, window] of windows) {
      if (at - window.start < windowMs) {
        open.set(key, window);
      }
    }
    if (open.size < maxKeys) {
      windows = open;
      return;
    }
    const kept = new Map<string, Window>();
    let first = true;
    for (const [key, window] of open) {
      if (!first) {
        kept.set(key, window);
      }
      first = false;
    }
    windows = kept;
  };

  return Object.freeze({
    admit: (key: string): RateDecision => {
      const at = now();
      const current = windows.get(key);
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
      if (current === undefined && windows.size >= maxKeys) {
        makeRoom(at);
      }
      // An ended window is replaced in place.
      windows.set(key, { start: at, count: 1 });
      return ADMITTED;
    },
  });
}
