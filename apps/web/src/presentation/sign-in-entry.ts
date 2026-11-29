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

import { SELECTION_PATH } from "../application/sign-in-continuation.ts";

export type SignInEntry = {
  readonly title: string;
  readonly lead: string;
  readonly switchQuestion: string;
  readonly switchLabel: string;
  readonly switchHref: "/sign-up" | "/sign-up?path=attorney";
};

const PLAIN: SignInEntry = Object.freeze({
  title: "Sign in",
  lead: "Use the email address and password of your existing account.",
  switchQuestion: "New to Rosuno?",
  switchLabel: "Create an account",
  switchHref: "/sign-up",
});

const SELECTION: SignInEntry = Object.freeze({
  ...PLAIN,
  title: "Sign in to send your request",
  lead: "Your attorney and consultation choices are kept.",
});

const APPLICATION: SignInEntry = Object.freeze({
  ...PLAIN,
  switchQuestion: "Not on Rosuno yet?",
  switchLabel: "Apply to join",
  switchHref: "/sign-up?path=attorney",
});

export function signInEntryOf(continuation: string | null): SignInEntry {
  if (continuation === null) {
    return PLAIN;
  }
  if (continuation.startsWith(`${SELECTION_PATH}?`)) {
    return SELECTION;
  }
  return continuation === "/attorney/apply" ? APPLICATION : PLAIN;
}
