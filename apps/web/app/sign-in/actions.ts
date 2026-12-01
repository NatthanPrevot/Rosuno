"use server";

// Existing-account sign-in and sign-out server actions (P2-005).
//
// Each action builds the provider port for its own request from the
// request-scoped server client, so no session or credential is shared between
// requests. Outcomes are verified through freshly initialized clients over the
// request's updated cookie store, never through the client that made the
// change. Next.js accepts these only as POST requests and applies its
// Server Action origin checks. The only destinations are fixed (DEV-001: the
// workspace route after a sign-in, the home page after a sign-out); nothing
// the caller sends chooses where to go. When sign-in cannot be
// attempted or the provider answers with anything but a rejection, one log
// line records only that fact and the provider's HTTP status.
//
// MVP-001 S5: after a confirmed sign-in, the one exception to the fixed
// destination is the discovery handoff: the form's one continuation field may
// name the attorney selection page, and the application rebuilds that path
// from its checked parameters (signInDestinationOf); any other value, or
// none, goes to the fixed workspace route (DEV-001), which decides the
// workspace on the server. No other destination exists. DEV-001: the
// destination comes from the centralized routing module, which also admits a
// protected page's own path as a continuation (a signed-out visitor of that
// page returns to it after signing in; the page decides its access again).
//
// MVP-001 S4: a sign-out first ends this session's application session and
// Instant mode on the server, best effort, through the same request-scoped
// client (scheduling_end_session), so Instant mode never survives sign-out.
//
// DEV-001 release 4: the provider's "email not confirmed" refusal, which it
// gives only after the correct password, is reported as its own outcome so
// the page can offer to send the confirmation email again; it is counted as
// a rejection, as before.
//
// MVP-001 S2 (PS-A4): the provider port also carries the request's
// server-only authentication-abuse control for sign-in, which the
// application asks before the provider, and a sign-out of the account's
// other sessions, used only after a confirmed sign-in judged suspicious. That
// sign-out goes through the same request-scoped client, which holds the new
// session and keeps it.
//
// DEV-001 release 5 (pass 16e; hosted E2E D4): after a confirmed sign-in with
// a booking continuation that already names how soon, the visitor goes
// straight on to the request review when their legal matter is unambiguous
// (exactly one open legal matter): the booking continuation's own use case
// (continuedSignInOf) decides the selection as its page does and records it
// as its form does, through the discovery production sources, over the new
// session. Its only destinations are the checked continuation itself and
// the review of the selection the database recorded; a selection not
// completed writes one log line naming only the outcome.

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import {
  signInExistingAccount,
  signOutCurrentSession,
  type AuthenticationProvider,
  type SessionRead,
  type SignInState,
} from "../../src/application/authentication-entry.ts";
import { continuedSignInOf } from "../../src/application/booking-continuation.ts";
import { signInDestinationOf } from "../../src/application/workspace-routing.ts";
import { DISCOVERY_SOURCES } from "../../src/infrastructure/discovery/discovery-adapter.ts";
import { createAuthenticationAbuseControl } from "../../src/infrastructure/identity/authentication-abuse-control.ts";
import { SUPABASE_SERVER_SESSION_SOURCE } from "../../src/infrastructure/identity/server-session-source.ts";
import { createSupabaseServerClient } from "../../src/infrastructure/identity/supabase-server.ts";
import { logRequestEvent } from "../../src/infrastructure/observability/request-log.ts";
import { endSchedulingSession } from "../../src/infrastructure/scheduling/attorney-schedule-adapter.ts";

type ServerClient = Awaited<ReturnType<typeof createSupabaseServerClient>>;

// One verified claims read of a client's session, reduced to the provider's
// opaque session id. Only a successful read that finds nothing is "none"; a
// provider error, a missing client, or a malformed id proves nothing. A
// thrown read is left to the application boundary, which treats it the same.
async function sessionOf(client: ServerClient): Promise<SessionRead> {
  if (client === null) {
    return { kind: "unreadable" };
  }
  const read = await client.auth.getClaims();
  if (read.error !== null) {
    return { kind: "unreadable" };
  }
  if (read.data === null) {
    return { kind: "none" };
  }
  const id: unknown = read.data.claims.session_id;
  return typeof id === "string"
    ? { kind: "session", id }
    : { kind: "unreadable" };
}

async function requestProvider(): Promise<AuthenticationProvider | null> {
  const client = await createSupabaseServerClient();
  if (client === null) {
    await logRequestEvent("warn", "auth.provider_unconfigured");
    return null;
  }
  return Object.freeze({
    signInWithPassword: async ({ email, password }) => {
      const { error } = await client.auth.signInWithPassword({
        email,
        password,
      });
      if (error === null) {
        return "accepted";
      }
      // DEV-001 release 4: the provider names an unconfirmed address only
      // after the correct password; no session is started.
      if (error.code === "email_not_confirmed") {
        return "unconfirmed";
      }
      if (error.status !== 400) {
        await logRequestEvent("warn", "auth.sign_in.provider_unavailable", {
          status: error.status,
        });
      }
      return error.status === 400 ? "rejected" : "unavailable";
    },
    // Ends only this browser's session; other sessions are left as they are.
    // MVP-001 S4: first, best effort, the session's own server step ends its
    // application session and Instant mode; it never blocks or fails
    // sign-out.
    signOut: async () => {
      await endSchedulingSession(client);
      const { error } = await client.auth.signOut({ scope: "local" });
      return error === null;
    },
    // Ends every other session of the account this client is signed in to,
    // keeping this browser's new session.
    signOutOtherSessions: async () => {
      const { error } = await client.auth.signOut({ scope: "others" });
      return error === null;
    },
    // What this client itself holds. Its storage answers from its own memory
    // ahead of the request's cookies, and a failed cookie write is swallowed,
    // so this names the session it issued and proves nothing about storage.
    issuedSession: () => sessionOf(client),
    // A freshly initialized client keeps nothing in memory: it reads only the
    // request's cookie store, which already carries this request's cookie
    // updates. That store can change before the response carrying it is
    // written, so this is not proof that the browser received it.
    storedSession: async () => sessionOf(await createSupabaseServerClient()),
    // The trusted claims boundary over a fresh client on every read: the same
    // boundary, over the same updated cookie state, that the next page reads.
    session: SUPABASE_SERVER_SESSION_SOURCE,
    abuseControl: createAuthenticationAbuseControl("sign_in"),
  } satisfies AuthenticationProvider);
}

// The previous state comes back from the browser and is never read.
export async function signIn(
  _previous: SignInState,
  formData: FormData,
): Promise<SignInState> {
  const state = await signInExistingAccount(requestProvider, formData);
  if (state.status === "signed-in") {
    revalidatePath("/");
    const continued = await continuedSignInOf(
      DISCOVERY_SOURCES,
      signInDestinationOf(formData),
    );
    if (
      continued.selection === "unavailable" ||
      continued.selection === "outcome-unknown"
    ) {
      await logRequestEvent("warn", "discovery.action_not_completed", {
        operation: "selectAttorneyAfterSignIn",
        outcome: continued.selection,
      });
    }
    redirect(continued.destination);
  }
  return state;
}

export async function signOut(): Promise<void> {
  const state = await signOutCurrentSession(requestProvider);
  if (state.status !== "signed-out") {
    // Shown only as the generic error boundary; never reported as success.
    throw new Error("Sign-out could not be completed.");
  }
  revalidatePath("/");
  redirect("/");
}
