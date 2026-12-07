import type { SupabaseClient } from "@supabase/supabase-js";
import { cache } from "react";

import type { ServerSessionSource } from "../../application/session.ts";

type ClaimsClient = {
  readonly auth: Pick<SupabaseClient["auth"], "getClaims">;
};

type ClaimsClientSource = () => Promise<ClaimsClient | null>;

async function createDefaultClaimsClient(): Promise<ClaimsClient | null> {
  const { createSupabaseServerClient } = await import("./supabase-server.ts");

  return createSupabaseServerClient();
}

export function createSupabaseServerSessionSource(
  clientSource: ClaimsClientSource = createDefaultClaimsClient,
): ServerSessionSource {
  return Object.freeze({
    currentSubject: async () => {
      try {
        const client = await clientSource();

        if (client === null) {
          return null;
        }

        const result = await client.auth.getClaims();

        if (
          result === null ||
          typeof result !== "object" ||
          result.error !== null
        ) {
          return null;
        }

        const claims = result.data?.claims;

        if (claims === null || typeof claims !== "object") {
          return null;
        }

        const subject = claims.sub;

        if (typeof subject !== "string" || subject.trim() === "") {
          return null;
        }

        return subject;
      } catch {
        return null;
      }
    },
  });
}

// DEV-001 release 6 (pass 17a; server time per page): the request's subject
// is read once per server render (React's cache, scoped to one request: the
// layout, the gate, the page and its use cases of one render share it;
// nothing outlives the request). Outside a render (a Server Action, a route
// handler) every call reads afresh, as before.
const sessionSource = createSupabaseServerSessionSource();

export const SUPABASE_SERVER_SESSION_SOURCE: ServerSessionSource =
  Object.freeze({
    currentSubject: cache(() => sessionSource.currentSubject()),
  });
