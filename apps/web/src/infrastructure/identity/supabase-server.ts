import { createServerClient } from "@supabase/ssr";
import { cookies } from "next/headers";
import { NextResponse, type NextRequest } from "next/server";
import { cache } from "react";

import { createReadMemo } from "./request-read-memo.ts";

const REQUIRED_CACHE_HEADERS = ["cache-control", "expires", "pragma"] as const;

type SupabaseConfiguration = {
  readonly url: string;
  readonly publishableKey: string;
};

function readSupabaseConfiguration(): SupabaseConfiguration | null {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const publishableKey = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;

  if (
    typeof url !== "string" ||
    url.trim() === "" ||
    typeof publishableKey !== "string" ||
    publishableKey.trim() === ""
  ) {
    return null;
  }

  try {
    const parsed = new URL(url);

    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      return null;
    }
  } catch {
    return null;
  }

  return Object.freeze({
    url,
    publishableKey,
  });
}

// DEV-001 performance pass (P1): one read memo per server request, shared by
// every Supabase client the request creates (request-read-memo.ts explains
// what is shared and why it is safe). Outside a request scope React's cache
// does not hold, and each client gets its own memo.
const requestReadMemo = cache(() => createReadMemo());

export async function createSupabaseServerClient() {
  const configuration = readSupabaseConfiguration();

  if (configuration === null) {
    return null;
  }

  const cookieStore = await cookies();
  // DEV-001 release 6 pass 18g (owner decision #57): the site key and the
  // visitor's digest, so the database limits this server's public reads per
  // visitor rather than per hosting address.
  const { publicReadHeaders } =
    await import("../discovery/public-read-identity.ts");
  const headers = { ...(await publicReadHeaders()) };

  return createServerClient(configuration.url, configuration.publishableKey, {
    global: { headers, fetch: requestReadMemo().fetch },
    cookies: {
      getAll() {
        return cookieStore.getAll();
      },
      setAll(cookiesToSet, _headers) {
        try {
          cookiesToSet.forEach(({ name, value, options }) => {
            cookieStore.set(name, value, options);
          });
        } catch {
          // Server Components cannot write cookies.
          // Proxy owns refresh writes.
        }
      },
    },
  });
}

export async function refreshSupabaseSession(
  request: NextRequest,
): Promise<NextResponse> {
  let response = NextResponse.next({
    request,
  });

  const configuration = readSupabaseConfiguration();

  if (configuration === null) {
    return response;
  }

  try {
    const supabase = createServerClient(
      configuration.url,
      configuration.publishableKey,
      {
        cookies: {
          getAll() {
            return request.cookies.getAll();
          },
          setAll(cookiesToSet, headers) {
            cookiesToSet.forEach(({ name, value }) => {
              request.cookies.set(name, value);
            });

            response = NextResponse.next({
              request,
            });

            cookiesToSet.forEach(({ name, value, options }) => {
              response.cookies.set(name, value, options);
            });

            for (const [name, value] of Object.entries(headers)) {
              const normalizedName = name.toLowerCase();

              if (
                REQUIRED_CACHE_HEADERS.some(
                  (required) => required === normalizedName,
                )
              ) {
                response.headers.set(normalizedName, value);
              }
            }
          },
        },
      },
    );

    await supabase.auth.getClaims();
  } catch {
    // Authentication remains untrusted here.
    // The session adapter independently fails closed.
  }

  return response;
}
