"use client";

// The request confirmation form (MVP-001 S6). It posts exactly the Referral,
// the path, the chosen option and, for a scheduled Request, the chosen start
// time, to the request action, and shows only the fixed message for the
// state that action returns. The server decides everything again, the price
// included; a created Request opens its own page (DEV-001 release 6, pass
// 17a: the page the action answered with, through the App Router). DEV-001
// pass 3 (N-C1): or, when its payment step starts, the payment provider's
// hosted page (a full navigation to the provider).
//
// MVP-001 S6 PS-A3: the optional plain-text message, with the maximum the
// server provided and a live character count (Unicode code points, as the
// database counts them). Over the maximum the form says so and cannot be
// sent; the server action and the database check the message again on their
// own. Without a maximum no message field is offered and a fixed sentence
// says so.

import { useActionState, useState } from "react";

import {
  INITIAL_REQUEST_STATE,
  messageLength,
  type RequestPath,
} from "../../../../src/application/consultation-request.ts";
import {
  ActionDestination,
  Alert,
  Cluster,
  Stack,
  SubmitButton,
  Text,
  TextAreaField,
} from "../../../../src/presentation/design-system.tsx";
import {
  MESSAGE_LABEL,
  messageCount,
  messageHint,
  messageOverBy,
  NO_MESSAGE,
  requestMessage,
} from "../../../../src/presentation/request-labels.ts";
import {
  createRequestAction,
  type CreateRequestActionState,
} from "../actions.ts";

export function ConfirmRequestForm({
  referralId,
  path,
  modality,
  durationMinutes,
  slotStart,
  messageMaximum,
}: {
  readonly referralId: string;
  readonly path: RequestPath;
  readonly modality: string;
  readonly durationMinutes: number;
  readonly slotStart: string | null;
  readonly messageMaximum: number | null;
}) {
  const [state, action, pending] = useActionState<
    CreateRequestActionState,
    FormData
  >(createRequestAction, INITIAL_REQUEST_STATE);
  const [draft, setDraft] = useState("");
  const used = messageLength(draft);
  const over = messageMaximum === null ? 0 : Math.max(0, used - messageMaximum);
  const message = requestMessage(state);
  return (
    <Stack>
      {/* DEV-001 release 6 (pass 17a): the created Request's page, as the
          server answered it. */}
      <ActionDestination to={state.destination ?? null} />
      {message === null ? null : (
        <Alert
          tone={message.tone}
          title={message.title}
          role={message.tone === "error" ? "alert" : "status"}
        >
          {message.body}
        </Alert>
      )}
      <form action={action}>
        <Stack>
          <input type="hidden" name="referral" value={referralId} />
          <input type="hidden" name="path" value={path} />
          <input type="hidden" name="modality" value={modality} />
          <input
            type="hidden"
            name="duration"
            value={String(durationMinutes)}
          />
          {slotStart === null ? null : (
            <input type="hidden" name="slot" value={slotStart} />
          )}
          {messageMaximum === null ? (
            <Text tone="muted">{NO_MESSAGE}</Text>
          ) : (
            <>
              <TextAreaField
                id="request-message"
                name="message"
                label={MESSAGE_LABEL}
                hint={messageHint(messageMaximum)}
                rows={5}
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
                errors={over > 0 ? messageOverBy(over) : undefined}
              />
              <Text tone="muted">
                <span id="request-message-count" aria-live="polite">
                  {messageCount(used, messageMaximum)}
                </span>
              </Text>
            </>
          )}
          <Cluster>
            {/* DEV-001 pass 3 (N-C1): one click sends the request and opens
                the payment step. */}
            <SubmitButton variant="primary" disabled={pending || over > 0}>
              {pending ? (
                <>
                  <span className="spin" aria-hidden="true" />
                  Checking availability…
                </>
              ) : (
                "Send request"
              )}
            </SubmitButton>
          </Cluster>
        </Stack>
      </form>
    </Stack>
  );
}
