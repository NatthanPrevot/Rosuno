// The sign-in card's fixed copy for one checked continuation (DEV-001 pass
// 7; PASS6-SPEC §4 row 28; the owner's UI/UX design, Auth.dc.html).
//
// Pure: it reads only the continuation the sign-in page has already checked
// (continuationOf rebuilt it from checked parts, or it is null) and answers
// one of three fixed texts. A selection keeps the design's heading and lead
// for sending a request; the attorney application's own continuation offers
// the attorney sign-up ("Apply to join"); anything else offers the client
// sign-up. The text decides nothing: the sign-in action checks the
// continuation again, and the sign-up page decides its own path.
//
// DEV-001 release 4 (pass 15c; the owner's directive: administrators never
// appear as clients while signing in): the plain card is role-neutral ("Sign
// in to Rosuno", for clients, attorneys and staff alike) with the neutral
// aside; only a booking continuation keeps the client's words and aside, and
// its "Create an account" link carries the checked continuation to the
// sign-up page (signUpPathWith rebuilds it from the checked path only).

import {
  SELECTION_PATH,
  signUpPathWith,
} from "../application/sign-in-continuation.ts";

// Which aside the card sits beside: the neutral one (every account), the
// client's (a booking continuation) or the attorney's (the application).
export type SignInAudience = "neutral" | "client" | "attorney";

export type SignInEntry = {
  readonly title: string;
  readonly lead: string;
  readonly switchQuestion: string;
  readonly switchLabel: string;
  // "/sign-up", "/sign-up?path=attorney", or the sign-up page with the
  // checked booking continuation.
  readonly switchHref: string;
  readonly audience: SignInAudience;
};

const PLAIN: SignInEntry = Object.freeze({
  title: "Sign in to Rosuno",
  lead: "Use the email address and password of your Rosuno account.",
  switchQuestion: "New to Rosuno?",
  switchLabel: "Create an account",
  switchHref: "/sign-up",
  audience: "neutral",
});

const SELECTION: SignInEntry = Object.freeze({
  ...PLAIN,
  title: "Sign in to send your request",
  lead: "Your attorney and consultation choices are kept.",
  audience: "client",
});

const APPLICATION: SignInEntry = Object.freeze({
  ...PLAIN,
  switchQuestion: "Not on Rosuno yet?",
  switchLabel: "Apply to join",
  switchHref: "/sign-up?path=attorney",
  audience: "attorney",
});

export function signInEntryOf(continuation: string | null): SignInEntry {
  if (continuation === null) {
    return PLAIN;
  }
  if (continuation.startsWith(`${SELECTION_PATH}?`)) {
    return Object.freeze({
      ...SELECTION,
      switchHref: signUpPathWith(continuation),
    });
  }
  return continuation === "/attorney/apply" ? APPLICATION : PLAIN;
}
