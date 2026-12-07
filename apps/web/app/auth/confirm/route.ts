// Email confirmation handler (P2-006).
//
// GET only renders. For a well-formed confirmation link it shows a minimal
// first-party page whose one form the user must submit; without a token it
// offers the explicit resume action. It verifies nothing, builds no provider
// client, calls no provisioning, and writes no cookie, so a scanner or
// prefetch cannot consume a token or start a session. (The unchanged proxy
// may still refresh an existing session on any request; that is session
// maintenance, not confirmation.) Only a deliberate POST from the one
// configured application origin, with exactly the fields this handler
// renders, verifies the token once through the request-scoped Auth client or
// resumes a confirmed account; the application boundary decides the outcome.
// The token appears only in the incoming link and the hidden form field.
// Every response is uncacheable, unindexed, and unframed. Its referrer policy
// is strict-origin (MVP-001 S1 correction): a referrer never carries the
// link's path or token, and the browser still sends the real Origin that the
// POST check requires (under no-referrer browsers send "Origin: null", so
// every confirmation was refused). It loads no script or outside resource,
// and the only destinations are fixed first-party paths (DEV-001: a
// confirmed account goes to the fixed workspace route, which routes it).
// DEV-001 release 4: each page carries the Rosuno brand and the design's
// card and button from one static first-party stylesheet
// (public/styles/confirm.css, with the self-hosted fonts it names), and says
// what happens next; its policy admits exactly those (style-src and
// font-src 'self') instead of inline styles, and still no script, image,
// frame or connection. Verification, the origin checks, the fields and the
// destinations are unchanged.
//
// DEV-001 release 6 (pass 17c1; the owner's directive of 2026-12-01: no
// generic message covering both clients and attorneys, no unnecessary
// homepage-return links on confirmation screens, recovery and exit kept):
// the confirmation page is its title, one line and its one button; it no
// longer lists what happens next for both kinds of account (the link names
// neither, so the page can't know which), because a confirmed account goes
// on to its own place: the fixed workspace route sends it where its
// registration path and standing say (an attorney account to the attorney
// application's welcome, a client account to its own workspace), and that
// page speaks to it. No page links back to the home page: the brand in the
// header stays the exit, and Sign in stays wherever it is the recovery.

import {
  confirmRegistrationEmail,
  resumeRegistration,
  type ConfirmationProvider,
  type ConfirmationResult,
  type ConfirmationSources,
  type TokenVerification,
  type VerifiedUserRead,
} from "../../../src/application/client-registration.ts";
import { createRegistrationProvisioning } from "../../../src/infrastructure/identity/registration-provisioning.ts";
import { SUPABASE_SERVER_SESSION_SOURCE } from "../../../src/infrastructure/identity/server-session-source.ts";

export const dynamic = "force-dynamic";

// Conservative bounds that only reject malformed links: the token is never
// used to find an account, and only the provider decides whether it is valid.
const TOKEN_HASH = /^[A-Za-z0-9_-]{20,128}$/;
const MAX_BODY_BYTES = 1024;

const RESPONSE_HEADERS = Object.freeze({
  "cache-control": "no-store, max-age=0",
  pragma: "no-cache",
  "referrer-policy": "strict-origin",
  "x-robots-tag": "noindex, nofollow, noarchive",
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
  "content-security-policy":
    "default-src 'none'; style-src 'self'; font-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
});

type Link =
  | { readonly kind: "token"; readonly tokenHash: string }
  | { readonly kind: "resume" };

const RESUME: Link = Object.freeze({ kind: "resume" });

// The one server-trusted application origin, taken from server
// configuration only, or null when it is absent or not an exact http(s)
// origin. The request's Host and forwarding headers are never authority.
function trustedOrigin(): string | null {
  const configured = process.env.ROSUNO_AUTH_PUBLIC_ORIGIN;
  if (typeof configured !== "string") {
    return null;
  }
  try {
    const parsed = new URL(configured);
    return (parsed.protocol === "https:" || parsed.protocol === "http:") &&
      parsed.origin === configured
      ? configured
      : null;
  } catch {
    return null;
  }
}

function originOf(url: string): string | null {
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

// The internal listener a self-hosted Next.js server reports as the request
// URL's origin (MVP-001 S1 correction): behind a reverse proxy, `next start`
// reports http://localhost:<port> whatever public host the browser used, and
// forwarding headers are never authority here, so that form says nothing
// about the public target. P2-926: bound to the unspecified address (Replit's
// `next start --hostname 0.0.0.0`), it reports 0.0.0.0:<port> as the host,
// which likewise says nothing about the public target; its scheme follows the
// forwarded protocol (https behind Replit's edge), which is never authority.
// Only exact loopback names over plain HTTP, or the unspecified address over
// HTTP or HTTPS, qualify.
const INTERNAL_LISTENER =
  /^(?:http:\/\/(?:localhost|127\.0\.0\.1|\[::1\])|https?:\/\/0\.0\.0\.0)(?::[0-9]{1,5})?$/;

// Whether the request targets the configured origin as far as this server
// can tell: the configured origin itself (a direct deployment), or the
// internal listener above (a proxied deployment). Any other target is
// refused. This never replaces the browser Origin check on POST.
function targetsConfiguredOrigin(request: Request, origin: string): boolean {
  const target = originOf(request.url);
  return (
    target === origin || (target !== null && INTERNAL_LISTENER.test(target))
  );
}

// Exactly one token_hash and type=email, or exactly one intent=resume when
// resume is allowed. Any other key, a repeat, or a malformed value is null.
function linkOf(
  params: URLSearchParams,
  resume: "none" | "allowed",
): Link | null {
  const keys = [...params.keys()];
  if (
    resume === "allowed" &&
    keys.length === 1 &&
    params.getAll("intent").length === 1 &&
    params.get("intent") === "resume"
  ) {
    return RESUME;
  }
  if (
    keys.length !== 2 ||
    params.getAll("token_hash").length !== 1 ||
    params.getAll("type").length !== 1 ||
    params.get("type") !== "email"
  ) {
    return null;
  }
  const tokenHash = params.get("token_hash");
  return tokenHash !== null && TOKEN_HASH.test(tokenHash)
    ? Object.freeze({ kind: "token", tokenHash })
    : null;
}

// The form body as text, or null when it is not a URL-encoded form, exceeds
// the bound, or is not valid UTF-8.
async function formBodyOf(request: Request): Promise<string | null> {
  const type = request.headers.get("content-type");
  if (
    type === null ||
    type.split(";")[0].trim().toLowerCase() !==
      "application/x-www-form-urlencoded"
  ) {
    return null;
  }
  const declared = request.headers.get("content-length");
  if (
    declared !== null &&
    (!/^\d+$/.test(declared) || Number(declared) > MAX_BODY_BYTES)
  ) {
    return null;
  }
  if (request.body === null) {
    return "";
  }
  const reader = request.body.getReader();
  const body = new Uint8Array(MAX_BODY_BYTES);
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      if (size + value.byteLength > MAX_BODY_BYTES) {
        await reader.cancel();
        return null;
      }
      body.set(value, size);
      size += value.byteLength;
    }
    return new TextDecoder("utf-8", { fatal: true }).decode(
      body.subarray(0, size),
    );
  } catch {
    return null;
  }
}

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

// DEV-001 release 4: the one static, first-party stylesheet of these pages.
const STYLESHEET = "/styles/confirm.css";

function page(title: string, body: string, status: number): Response {
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow, noarchive">
<meta name="referrer" content="strict-origin">
<title>${escapeHtml(title)} | Rosuno</title>
<link rel="stylesheet" href="${STYLESHEET}">
</head>
<body>
<header class="bar"><a class="brand" href="/"><span class="mark" aria-hidden="true"></span>rosuno</a></header>
<main>
<div class="card">
<h1>${escapeHtml(title)}</h1>
${body}
</div>
</main>
</body>
</html>
`;
  return new Response(html, {
    status,
    headers: {
      ...RESPONSE_HEADERS,
      "content-type": "text/html; charset=utf-8",
    },
  });
}

const SIGN_IN_LINK = '<a href="/sign-in">Sign in</a>';

// The page's links, in one row below the card's content.
function links(...items: readonly string[]): string {
  return `<p class="links">${items.join("")}</p>`;
}

function confirmationPage(tokenHash: string): Response {
  return page(
    "Confirm your email address",
    `<p>One step to finish setting up your Rosuno account.</p>
<form method="post" action="/auth/confirm">
<input type="hidden" name="token_hash" value="${escapeHtml(tokenHash)}">
<input type="hidden" name="type" value="email">
<button type="submit">Confirm email address</button>
</form>`,
    200,
  );
}

function resumePage(): Response {
  return page(
    "Finish account confirmation",
    `<p>If you have already confirmed your email address but your account setup did not finish, sign in first, then select Finish setup.</p>
<form method="post" action="/auth/confirm">
<input type="hidden" name="intent" value="resume">
<button type="submit">Finish setup</button>
</form>
${links(SIGN_IN_LINK)}`,
    200,
  );
}

function unusableLinkPage(): Response {
  return page(
    "This link can't be used",
    `<p>The confirmation link is incomplete or malformed. Open the most recent link from your confirmation email.</p>`,
    400,
  );
}

function unavailablePage(): Response {
  return page(
    "Confirmation is unavailable",
    `<p>Email confirmation isn't available right now. Please try again later.</p>`,
    503,
  );
}

function refusedPage(status: number): Response {
  return page(
    "This request can't be completed",
    `<p>Open the most recent link from your confirmation email and try again.</p>`,
    status,
  );
}

function failedPage(): Response {
  return page(
    "We couldn't confirm your account",
    `<p>The link may have expired or already been used, or setup couldn't finish right now. If you have already confirmed your email address, sign in, then use Finish account confirmation on the home page.</p>
${links(SIGN_IN_LINK)}`,
    400,
  );
}

function redirectTo(path: "/workspace" | "/sign-in", origin: string): Response {
  return new Response(null, {
    status: 303,
    headers: { ...RESPONSE_HEADERS, location: new URL(path, origin).href },
  });
}

// DEV-001: a confirmed account continues to the fixed workspace route, where
// the centralized routing module decides its workspace (an account created
// through the attorney entry starts the attorney application there).
function resultResponse(result: ConfirmationResult, origin: string): Response {
  if (result === "confirmed") {
    return redirectTo("/workspace", origin);
  }
  if (result === "sign-in-needed") {
    return redirectTo("/sign-in", origin);
  }
  return failedPage();
}

const UNREADABLE_USER: VerifiedUserRead = Object.freeze({ kind: "unreadable" });
const REJECTED_VERIFICATION: TokenVerification = Object.freeze({
  kind: "rejected",
});

function userReadOf(result: {
  readonly data: {
    readonly user: {
      readonly id?: unknown;
      readonly email_confirmed_at?: unknown;
    } | null;
  };
  readonly error: unknown;
}): VerifiedUserRead {
  const user = result.data.user;
  return result.error !== null || user === null
    ? UNREADABLE_USER
    : Object.freeze({
        kind: "user",
        id: user.id,
        emailConfirmedAt: user.email_confirmed_at,
      });
}

// The request-scoped, unprivileged Auth client over this request's cookies.
// Verification may store the provider's session cookies through it; nothing
// privileged ever writes a cookie.
async function requestConfirmationProvider(): Promise<ConfirmationProvider | null> {
  const { createSupabaseServerClient } =
    await import("../../../src/infrastructure/identity/supabase-server.ts");
  const client = await createSupabaseServerClient();
  if (client === null) {
    return null;
  }
  return Object.freeze({
    verifyEmailToken: async (tokenHash) => {
      const { data, error } = await client.auth.verifyOtp({
        token_hash: tokenHash,
        type: "email",
      });
      if (error !== null) {
        return REJECTED_VERIFICATION;
      }
      const verifiedJwt = data.session?.access_token;
      return Object.freeze({
        kind: "verified",
        userId: data.user?.id,
        sessionUserId: data.session?.user?.id,
        readUser: async () =>
          typeof verifiedJwt === "string" && verifiedJwt !== ""
            ? userReadOf(await client.auth.getUser(verifiedJwt))
            : UNREADABLE_USER,
      });
    },
    currentUser: async () => userReadOf(await client.auth.getUser()),
    session: SUPABASE_SERVER_SESSION_SOURCE,
  } satisfies ConfirmationProvider);
}

const CONFIRMATION_SOURCES: ConfirmationSources = Object.freeze({
  provider: requestConfirmationProvider,
  provisioning: () => createRegistrationProvisioning(),
});

export function GET(request: Request): Response {
  const origin = trustedOrigin();
  if (origin === null || !targetsConfiguredOrigin(request, origin)) {
    return unavailablePage();
  }
  const params = new URL(request.url).searchParams;
  if ([...params.keys()].length === 0) {
    return resumePage();
  }
  const link = linkOf(params, "none");
  return link?.kind === "token"
    ? confirmationPage(link.tokenHash)
    : unusableLinkPage();
}

export async function POST(request: Request): Promise<Response> {
  const origin = trustedOrigin();
  if (origin === null) {
    return unavailablePage();
  }
  // The target must be the configured origin (or the internal listener of a
  // proxied deployment), and the browser's Origin must be exactly the
  // configured origin, from a same-origin form.
  const fetchSite = request.headers.get("sec-fetch-site");
  if (
    !targetsConfiguredOrigin(request, origin) ||
    request.headers.get("origin") !== origin ||
    (fetchSite !== null && fetchSite !== "same-origin")
  ) {
    return refusedPage(403);
  }
  const body = await formBodyOf(request);
  const submission =
    body === null ? null : linkOf(new URLSearchParams(body), "allowed");
  if (submission === null) {
    return refusedPage(400);
  }
  const result =
    submission.kind === "token"
      ? await confirmRegistrationEmail(
          CONFIRMATION_SOURCES,
          submission.tokenHash,
        )
      : await resumeRegistration(CONFIRMATION_SOURCES);
  return resultResponse(result, origin);
}
