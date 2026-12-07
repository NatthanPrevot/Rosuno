// Server-only delivery of the lost-authenticator recovery's email code and
// replacement link (DEV-001 release 6, pass 18g; owner decisions #54 and
// #55, DEC-20261206-RECOVERY-CHANNELS-AND-PUBLIC-READ-LIMITS).
//
// The email code: once a staff member's own session has opened a challenge
// (staff_begin_authenticator_email_check), the server generates an 8-digit
// code from the operating system's strong random source, sends only its
// SHA-256 (bound to the challenge id) through the privileged recovery arm
// port (authenticator_email_challenge_arm, service_role only), and emails
// the code at once to the address the database answers. The replacement
// link: once a staff member's own session has made a reset, the server
// generates a 256-bit link token, sends only its SHA-256 through the same
// port (authenticator_replacement_grant_arm), and emails the link to the
// address the email check proved. Neither secret is stored, logged or
// returned to the staff member's browser: it exists only in this function's
// memory and in the one email (the email provider keeps the message it sent;
// Rosuno keeps only the hash). Each email has a fixed idempotency key per
// challenge or reset, so a retried send is never a second message.
//
// Without email settings (the sending key and sender, and the site origin
// for the link) or the privileged binding there is no delivery port, so the
// application refuses before anything is opened or reset.

import { createHash, randomBytes, randomInt } from "node:crypto";

import { TOKEN_FIELD } from "../../application/authenticator-replacement.ts";
import type {
  DeliveryOutcome,
  RecoveryDelivery,
} from "../../application/staff-catalogs.ts";
import {
  createRecoveryArmPort,
  hasPrivilegedProjectBinding,
  type RecoveryArmAnswer,
} from "../identity/registration-provisioning.ts";
import {
  createTransactionalEmailProvider,
  emailDeliveryConfigured,
  transactionalEmailOrigin,
} from "../notifications/notification-jobs.ts";
import type {
  EmailMessage,
  EmailProvider,
} from "../../application/notifications.ts";

export const EMAIL_CODE_DIGITS = 8;
export const REPLACEMENT_PATH = "/account/authenticator/replace";

type ArmPort = {
  readonly armEmailChallenge: (
    challengeId: string,
    codeHash: string,
  ) => Promise<RecoveryArmAnswer | null>;
  readonly armReplacementGrant: (
    resetId: string,
    tokenHash: string,
  ) => Promise<RecoveryArmAnswer | null>;
};

export type RecoveryDeliveryDependencies = {
  readonly configured: () => boolean;
  readonly arm: () => Promise<ArmPort | null>;
  readonly provider: () => EmailProvider | null;
  readonly origin: () => string | null;
  readonly code?: () => string;
  readonly token?: () => string;
};

// An 8-digit code, uniformly drawn.
export function newEmailCode(): string {
  return String(randomInt(0, 10 ** EMAIL_CODE_DIGITS)).padStart(
    EMAIL_CODE_DIGITS,
    "0",
  );
}

// A 256-bit link token, 43 base64url characters.
export function newReplacementToken(): string {
  return randomBytes(32).toString("base64url");
}

// The database's own hash rules (authenticator_email_challenges.code_hash,
// authenticator_replacement_grants.token_hash).
export function emailCodeHashOf(challengeId: string, code: string): string {
  return createHash("sha256")
    .update(`${challengeId}:${code}`, "utf8")
    .digest("hex");
}

export function replacementTokenHashOf(linkToken: string): string {
  return createHash("sha256").update(linkToken, "utf8").digest("hex");
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function paragraphs(lines: readonly string[]): string {
  return lines.map((line) => `<p>${escapeHtml(line)}</p>`).join("");
}

export function emailCodeMessage(to: string, code: string): EmailMessage {
  const lines = [
    "Rosuno support is helping you recover access to your account.",
    `Your identity check code is ${code}.`,
    "Read this code to the Rosuno support person who is helping you. It works once and expires in 15 minutes.",
    "Rosuno will never ask for your password or for a code from your authenticator app. If you did not ask Rosuno support for help, do not share this code and contact Rosuno support.",
  ];
  return Object.freeze({
    to,
    subject: "Your Rosuno identity check code",
    text: lines.join("\n\n"),
    html: paragraphs(lines),
  });
}

// DEV-001 release 6 staging fixes (F17): the email cannot know the
// reader's time zone, so it names the zone in full, never a bare "UTC".
function utcText(at: string): string {
  return `${new Intl.DateTimeFormat("en-US", {
    dateStyle: "long",
    timeStyle: "short",
    timeZone: "UTC",
  }).format(new Date(at))} Coordinated Universal Time (UTC)`;
}

export function replacementLinkMessage(
  to: string,
  link: string,
  expiresAt: string,
): EmailMessage {
  const intro = [
    "Rosuno support reset the authenticator on your account, as you asked, and signed you out everywhere.",
    "Sign in, then open this link to set up your new authenticator app:",
  ];
  const after = [
    `The link works once and expires on ${utcText(expiresAt)}. After that a new recovery with Rosuno support is needed.`,
    "If you did not ask Rosuno support to reset your authenticator, do not open the link and contact Rosuno support.",
  ];
  return Object.freeze({
    to,
    subject: "Set up your new Rosuno authenticator",
    text: [...intro, link, ...after].join("\n\n"),
    html: `${paragraphs(intro)}<p><a href="${escapeHtml(link)}">${escapeHtml(link)}</a></p>${paragraphs(after)}`,
  });
}

function armedTo(answer: RecoveryArmAnswer | null): string | null {
  return answer?.outcome === "armed" && typeof answer.destination === "string"
    ? answer.destination
    : null;
}

function notArmed(answer: RecoveryArmAnswer | null): DeliveryOutcome {
  switch (answer?.outcome) {
    case "contact_changed":
      return "contact_changed";
    case "not_armable":
      return "not_armable";
    default:
      return "not_delivered";
  }
}

export function createRecoveryDelivery(
  dependencies: RecoveryDeliveryDependencies = {
    configured: () =>
      emailDeliveryConfigured() && hasPrivilegedProjectBinding(),
    arm: () => createRecoveryArmPort(),
    provider: () => createTransactionalEmailProvider(),
    origin: () => transactionalEmailOrigin(),
  },
): () => Promise<RecoveryDelivery | null> {
  const code = dependencies.code ?? newEmailCode;
  const drawToken = dependencies.token ?? newReplacementToken;
  return async () => {
    if (!dependencies.configured()) {
      return null;
    }
    const arm = await dependencies.arm();
    const provider = dependencies.provider();
    const origin = dependencies.origin();
    if (arm === null || provider === null || origin === null) {
      return null;
    }
    const sent = async (
      message: EmailMessage,
      key: string,
    ): Promise<DeliveryOutcome> => {
      try {
        const result = await provider.send(message, key);
        return result.kind === "accepted" ? "sent" : "not_delivered";
      } catch {
        return "not_delivered";
      }
    };
    return Object.freeze({
      sendEmailCode: async (challengeId: string) => {
        const secret = code();
        if (!new RegExp(`^[0-9]{${EMAIL_CODE_DIGITS}}$`).test(secret)) {
          return "not_delivered";
        }
        const answer = await arm.armEmailChallenge(
          challengeId,
          emailCodeHashOf(challengeId, secret),
        );
        const to = armedTo(answer);
        return to === null
          ? notArmed(answer)
          : sent(emailCodeMessage(to, secret), `recovery-code-${challengeId}`);
      },
      sendReplacementLink: async (resetId: string) => {
        const linkToken = drawToken();
        if (!/^[A-Za-z0-9_-]{43}$/.test(linkToken)) {
          return "not_delivered";
        }
        const answer = await arm.armReplacementGrant(
          resetId,
          replacementTokenHashOf(linkToken),
        );
        const to = armedTo(answer);
        if (to === null || typeof answer?.expiresAt !== "string") {
          return notArmed(answer);
        }
        const link = `${origin}${REPLACEMENT_PATH}?${TOKEN_FIELD}=${linkToken}`;
        return sent(
          replacementLinkMessage(to, link, answer.expiresAt),
          `replacement-link-${resetId}`,
        );
      },
    } satisfies RecoveryDelivery);
  };
}
