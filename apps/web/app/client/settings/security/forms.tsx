"use client";

// "Send reset link" on Account security (DEV-001 pass 10; the owner's UI/UX
// design, Client.dc.html Settings, `resetPw`; JOURNEY-FIXLIST client
// profile).
//
// It posts the signed-in account's own email address (from the page's
// account standing read) to the existing password recovery action of the
// forgot-password page (app/forgot-password/actions.ts), which reads only
// that address, asks its abuse control first and the provider once, and
// answers only its fixed neutral states. This form shows exactly the
// forgot-password page's messages for those states: it never says whether
// an email was delivered.

import { useActionState } from "react";

import { INITIAL_RECOVERY_REQUEST_STATE } from "../../../../src/application/account-recovery.ts";
import { requestRecovery } from "../../../forgot-password/actions.ts";
import { FormSubmit } from "../../../../src/presentation/app-link.tsx";

export function SendResetLink({ email }: { readonly email: string }) {
  const [state, formAction, pending] = useActionState(
    requestRecovery,
    INITIAL_RECOVERY_REQUEST_STATE,
  );
  return (
    <div className="stack l-g8">
      <form action={formAction}>
        <input type="hidden" name="email" value={email} />
        <FormSubmit className="btn btn-line btn-sm" disabled={pending}>
          Send reset link
        </FormSubmit>
      </form>
      {state.status === "submitted" ? (
        <p className="xs" role="status">
          If this email address belongs to an account, a recovery link has been
          requested for it. Delivery isn&apos;t guaranteed. Open the link in
          this browser, and request a new one if no email arrives.
        </p>
      ) : null}
      {state.status === "unavailable" ? (
        <p className="xs" role="alert">
          Password recovery isn&apos;t available right now. Please try again
          later.
        </p>
      ) : null}
      {state.status === "invalid" ? (
        <p className="xs" role="alert">
          Some details need attention before you can request a recovery link.
        </p>
      ) : null}
    </div>
  );
}
