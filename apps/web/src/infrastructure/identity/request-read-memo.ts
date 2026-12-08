// DEV-001 performance pass (P1): one server render asks the database the same
// read-only question many times (the signed-in Auth user, the User row, the
// staff capability answer...), once per independent data source. This fetch,
// given to the request's Supabase client, answers an identical read-only
// request a second time from the first answer, within one request only.
//
// What is shared, and why it is safe:
// - Only reads: a GET to the data API (/rest/v1/..., which cannot write; the
//   data API runs every GET in a read-only transaction) and the GET of the
//   request's own Auth user (/auth/v1/user). Database function calls (POST)
//   are never shared.
// - Identical means the same method, URL, body and every header (the caller's
//   token among them), so one caller's answer never reaches another caller.
// - Any other request (a write, any function call, a token refresh, a
//   sign-out) first forgets every stored answer, so a
//   read made after a write in the same request is always asked afresh.
// - Only successful answers are kept; a failure is never replayed to a later
//   caller, and a request carrying its own abort signal is never shared.
// - The store lives for one request (React's request cache); outside a
//   request scope each call gets a fresh store, which shares nothing.

type Snapshot = {
  readonly status: number;
  readonly statusText: string;
  readonly headers: readonly (readonly [string, string])[];
  readonly body: ArrayBuffer;
};

export type ReadMemo = {
  readonly fetch: typeof fetch;
  // How many requests were answered from the store and how many went out.
  readonly stats: () => { readonly shared: number; readonly sent: number };
};

function methodOf(input: RequestInfo | URL, init?: RequestInit): string {
  const own =
    init?.method ??
    (typeof Request !== "undefined" && input instanceof Request
      ? input.method
      : "GET");
  return own.toUpperCase();
}

function urlOf(input: RequestInfo | URL): URL | null {
  try {
    if (typeof input === "string") return new URL(input);
    if (input instanceof URL) return new URL(input.href);
    return new URL(input.url);
  } catch {
    return null;
  }
}

function headerPairsOf(
  input: RequestInfo | URL,
  init?: RequestInit,
): string[] {
  const merged = new Headers(
    typeof Request !== "undefined" && input instanceof Request
      ? input.headers
      : undefined,
  );
  new Headers(init?.headers).forEach((value, name) => merged.set(name, value));
  const pairs: string[] = [];
  merged.forEach((value, name) => pairs.push(`${name}:${value}`));
  return pairs.sort();
}

// The key of a shareable read, or null when the request is not one.
export function readKeyOf(
  input: RequestInfo | URL,
  init?: RequestInit,
): string | null {
  if (init?.signal) return null;
  if (typeof Request !== "undefined" && input instanceof Request) {
    // A prepared Request may carry a body stream or a signal of its own.
    return null;
  }
  const url = urlOf(input);
  if (url === null) return null;
  const method = methodOf(input, init);
  const path = url.pathname;
  if (method !== "GET") return null;
  if (!(path.startsWith("/rest/v1/") || path === "/auth/v1/user")) return null;
  if (init?.body !== undefined && init.body !== null) return null;
  return [method, url.href, headerPairsOf(input, init).join("\n")].join(
    "\n\n",
  );
}

function responseOf(snapshot: Snapshot): Response {
  return new Response(snapshot.body.slice(0), {
    status: snapshot.status,
    statusText: snapshot.statusText,
    headers: snapshot.headers.map(([name, value]): [string, string] => [name, value]),
  });
}

export function createReadMemo(
  base: typeof fetch = (...args) => fetch(...args),
): ReadMemo {
  const store = new Map<string, Promise<Snapshot | null>>();
  let shared = 0;
  let sent = 0;
  const memoFetch: typeof fetch = async (input, init) => {
    const key = readKeyOf(input, init);
    if (key === null) {
      // Not a shareable read: every stored answer is forgotten first.
      store.clear();
      sent += 1;
      return base(input, init);
    }
    const held = store.get(key);
    if (held !== undefined) {
      const snapshot = await held;
      if (snapshot !== null) {
        shared += 1;
        return responseOf(snapshot);
      }
    }
    sent += 1;
    const response = base(input, init);
    const pending = response.then(
      async (answer): Promise<Snapshot | null> => {
        if (!answer.ok) return null;
        const headers: [string, string][] = [];
        answer.headers.forEach((value, name) => headers.push([name, value]));
        return {
          status: answer.status,
          statusText: answer.statusText,
          headers,
          body: await answer.clone().arrayBuffer(),
        };
      },
      () => null,
    );
    // A failed answer settles as null: the next identical read is sent
    // afresh and takes its place.
    store.set(key, pending);
    return response;
  };
  return Object.freeze({
    fetch: memoFetch,
    stats: () => Object.freeze({ shared, sent }),
  });
}
