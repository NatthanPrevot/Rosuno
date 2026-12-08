"use client";

// DEV-001 release 6 staging fixes, phase P2: the reference consultation's
// controls (the deadline panel with Keep waiting / View options, the client's
// report, start, stop and recovery buttons, the End dialogs with the
// attorney's reasons, and the end-by-agreement proposal).
//
// Each control posts one command to the participant's own server action and
// shows only the fixed message for the answer; a hidden field names the
// command and the Consultation or proposal. The server decides everything
// again on submission. Keep waiting only acknowledges (nothing is recorded:
// spec CR-03).

import { useRouter } from "next/navigation";
import { useActionState, useEffect, useState } from "react";

import {
  INITIAL_TIMING_STATE,
  remainingMinutes,
  type TimingActionState,
  type TimingCommand,
} from "../application/consultation-timing.ts";
import {
  ATTORNEY_END_BODY,
  ATTORNEY_END_TITLE,
  attorneyEndRecordLine,
  CLIENT_END_TITLE,
  clientEndLeft,
  clientEndRecordLine,
  CONTINUE_LABEL,
  END_CONSULTATION_LABEL,
  END_NOTE_LABEL,
  END_REASON_LEGEND,
  END_REASON_OPTIONS,
  KEEP_GOING_LABEL,
  PROPOSE_END_LABEL,
  proposalReceivedLine,
  proposalSentLine,
  timingMessage,
  WITHDRAW_LABEL,
  type DeadlinePanelCopy,
  type StageAction,
} from "./consultation-timing-labels.ts";
import { AppLink } from "./app-link.tsx";
import { useServerNow } from "./countdown.tsx";
import { DeadlinePanel } from "./deadline-panel.tsx";
import { Alert, Button, SubmitButton } from "./design-system.tsx";
import { RichText } from "./rich-text.tsx";
import { JOIN_WARNINGS } from "./timing.ts";

export type TimingAction = (
  previous: TimingActionState,
  formData: FormData,
) => Promise<TimingActionState>;

function TimingMessage({ state }: { readonly state: TimingActionState }) {
  const message = timingMessage(state);
  if (message === null) {
    return null;
  }
  return (
    <Alert
      tone={message.tone}
      title={message.title}
      role={message.tone === "error" ? "alert" : "status"}
    >
      {message.body}
    </Alert>
  );
}

function Hidden({
  command,
  consultationId,
  fields,
}: {
  readonly command: TimingCommand;
  readonly consultationId: string | null;
  readonly fields?: Readonly<Record<string, string>>;
}) {
  return (
    <>
      <input type="hidden" name="command" value={command} />
      {consultationId === null ? null : (
        <input type="hidden" name="consultation" value={consultationId} />
      )}
      {Object.entries(fields ?? {}).map(([name, value]) => (
        <input key={name} type="hidden" name={name} value={value} />
      ))}
    </>
  );
}

// One command as one button.
export function TimingButton({
  action,
  command,
  consultationId,
  fields,
  label,
  primary = false,
  after,
}: {
  readonly action: TimingAction;
  readonly command: TimingCommand;
  readonly consultationId: string | null;
  readonly fields?: Readonly<Record<string, string>>;
  readonly label: string;
  readonly primary?: boolean;
  // Where to go once the server answered an outcome (the recovery links).
  readonly after?: string;
}) {
  const [state, submit, pending] = useActionState(action, INITIAL_TIMING_STATE);
  const router = useRouter();
  useEffect(() => {
    if (after !== undefined && state.status === "outcome") {
      router.push(after);
    }
  }, [after, router, state]);
  return (
    <form action={submit} className="stack l-g8">
      <TimingMessage state={state} />
      <Hidden
        command={command}
        consultationId={consultationId}
        fields={fields}
      />
      <SubmitButton
        variant={primary ? "primary" : "secondary"}
        disabled={pending}
      >
        {label}
      </SubmitButton>
    </form>
  );
}

const STAGE_COMMANDS: Readonly<
  Partial<
    Record<
      StageAction["key"],
      {
        readonly command: TimingCommand;
        readonly fields?: Readonly<Record<string, string>>;
      }
    >
  >
> = Object.freeze({
  report: { command: "report_absence" },
  start: { command: "client_start" },
  stop: { command: "stop_waiting" },
  refund: { command: "recovery_choice", fields: { choice: "refund_review" } },
  pick: { command: "recovery_choice", fields: { choice: "new_time" } },
  find: { command: "recovery_choice", fields: { choice: "another_attorney" } },
});

// The stage's actions: the client's commands, the recovery choices (Pick a
// new time and Find another attorney record the choice, then go on), the
// complaint link and Rejoin (the room panel below).
export function StageActions({
  acts,
  action,
  consultationId,
  links,
}: {
  readonly acts: readonly StageAction[];
  readonly action: TimingAction;
  readonly consultationId: string;
  readonly links: {
    readonly pick: string;
    readonly find: string;
    readonly tell: string;
  };
}) {
  if (acts.length === 0) {
    return null;
  }
  return (
    <div className="row rz-cluster">
      {acts.map((act) => {
        if (act.key === "tell") {
          return (
            <AppLink
              key={act.key}
              className="btn btn-ink btn-sm"
              href={links.tell}
            >
              {act.label}
            </AppLink>
          );
        }
        if (act.key === "rejoin") {
          return (
            <AppLink key={act.key} className="btn btn-ink btn-sm" href="#room">
              {act.label}
            </AppLink>
          );
        }
        const spec = STAGE_COMMANDS[act.key];
        if (spec === undefined) {
          return null;
        }
        return (
          <TimingButton
            key={act.key}
            action={action}
            command={spec.command}
            consultationId={consultationId}
            fields={spec.fields}
            label={act.label}
            primary={act.primary}
            after={
              act.key === "pick"
                ? links.pick
                : act.key === "find"
                  ? links.find
                  : undefined
            }
          />
        );
      })}
    </div>
  );
}

// The one deadline as the design's panel, with Keep waiting / View options.
export function TimingPanel({
  id,
  panel,
  serverNow,
  action,
  consultationId,
}: {
  readonly id: string;
  readonly panel: DeadlinePanelCopy;
  readonly serverNow: number;
  readonly action: TimingAction | null;
  readonly consultationId: string;
}) {
  const [options, setOptions] = useState(false);
  const [kept, setKept] = useState(false);
  if (panel.until === null) {
    return null;
  }
  const deadline = new Date(panel.until).toISOString();
  const windowStart =
    panel.from === null ? null : new Date(panel.from).toISOString();
  return (
    <DeadlinePanel
      id={id}
      tone={panel.tone}
      title={<RichText text={panel.title} />}
      countdownLabel={panel.countdownLabel}
      deadline={deadline}
      serverNow={serverNow}
      windowStart={windowStart}
      thresholds={JOIN_WARNINGS}
      sub={panel.sub.length === 0 ? undefined : <RichText text={panel.sub} />}
      warn={panel.warn === "" ? undefined : panel.warn}
      flag={
        panel.flag.length === 0 ? undefined : <RichText text={panel.flag} />
      }
    >
      {panel.acts.length === 0 ? null : (
        <div className="stack l-g8">
          <div className="row rz-cluster">
            <Button
              variant="secondary"
              onClick={() => {
                setKept(true);
                setOptions(false);
              }}
            >
              Keep waiting
            </Button>
            <Button
              variant="secondary"
              aria-expanded={options}
              onClick={() => setOptions(!options)}
            >
              View options
            </Button>
          </div>
          {kept && !options ? (
            <p className="sm" role="status">
              You’re still waiting. Nothing was changed.
            </p>
          ) : null}
          {options ? (
            <dl className="cux-more">
              {panel.opts.map((option, index) => (
                <div key={index}>
                  <dt>
                    <RichText text={option.h} />
                  </dt>
                  <dd>
                    <RichText text={option.d} />
                  </dd>
                </div>
              ))}
            </dl>
          ) : null}
          {options && action !== null
            ? panel.optActs.map((optAct) => (
                <TimingButton
                  key={optAct.key}
                  action={action}
                  command="stop_waiting"
                  consultationId={consultationId}
                  label={optAct.label}
                  primary
                />
              ))
            : null}
        </div>
      )}
    </DeadlinePanel>
  );
}

// The End control: the attorney's with the required reason (the reasoned
// early end), the client's with its confirmation; and Propose ending now.
// The minutes remaining are read on the server-anchored clock from the
// stored fixed end, in whole minutes rounded down as the End record keeps
// them (final retest: the dialog and the record agree). While the other
// participant's end-by-agreement proposal is open, its answer is the one end
// control (final retest: one "End consultation" only).
export function ReferenceEndControl({
  role,
  action,
  consultationId,
  fixedEnd,
  serverNow,
  proposal,
  otherName,
}: {
  readonly role: "client" | "attorney";
  readonly action: TimingAction;
  readonly consultationId: string;
  // The stored fixed end E and the server's clock reading at render (ms).
  readonly fixedEnd: number;
  readonly serverNow: number;
  // The open end-by-agreement proposal, if any.
  readonly proposal: { readonly id: string; readonly mine: boolean } | null;
  readonly otherName: string;
}) {
  const [endState, endSubmit, ending] = useActionState(
    action,
    INITIAL_TIMING_STATE,
  );
  const [proposeState, proposeSubmit, proposing] = useActionState(
    action,
    INITIAL_TIMING_STATE,
  );
  const [answerState, answerSubmit, answering] = useActionState(
    action,
    INITIAL_TIMING_STATE,
  );
  const [dialog, setDialog] = useState<"end" | "propose" | null>(null);
  const now = useServerNow(serverNow);
  const minutes = remainingMinutes(fixedEnd, now ?? serverNow);
  const received = proposal !== null && !proposal.mine;
  const [reason, setReason] = useState<string>("");
  const [note, setNote] = useState("");
  const pending = ending || proposing || answering;
  const reasonValid =
    reason !== "" && (reason !== "other" || note.trim() !== "");
  const isAttorney = role === "attorney";
  const reasons = (
    <fieldset className="stack l-g6">
      <legend className="sm b">{END_REASON_LEGEND}</legend>
      {END_REASON_OPTIONS.map((option) => (
        <label key={option.value} className="row l-g8 sm">
          <input
            type="radio"
            name="reason"
            value={option.value}
            checked={reason === option.value}
            onChange={() => setReason(option.value)}
          />
          {option.label}
        </label>
      ))}
      {reason === "other" ? (
        <label className="stack l-g4 sm">
          {END_NOTE_LABEL}
          <textarea
            name="note"
            maxLength={1000}
            rows={3}
            value={note}
            onChange={(event) => setNote(event.target.value)}
          />
        </label>
      ) : null}
    </fieldset>
  );
  return (
    <div className="stack l-g8">
      <TimingMessage state={endState} />
      <TimingMessage state={proposeState} />
      <TimingMessage state={answerState} />
      {proposal === null ? null : proposal.mine ? (
        <form action={answerSubmit} className="stack l-g6">
          <p className="sm" role="status">
            {proposalSentLine(otherName)}
          </p>
          <Hidden
            command="withdraw_proposal"
            consultationId={consultationId}
            fields={{ proposal: proposal.id }}
          />
          <SubmitButton variant="secondary" disabled={pending}>
            {WITHDRAW_LABEL}
          </SubmitButton>
        </form>
      ) : (
        <div className="stack l-g6">
          <p className="sm" role="status">
            {proposalReceivedLine(otherName, minutes)}
          </p>
          <div className="row rz-cluster">
            <form action={answerSubmit}>
              <Hidden
                command="answer_proposal"
                consultationId={consultationId}
                fields={{ proposal: proposal.id, accept: "no" }}
              />
              <SubmitButton variant="primary" disabled={pending}>
                {CONTINUE_LABEL}
              </SubmitButton>
            </form>
            <form action={answerSubmit}>
              <Hidden
                command="answer_proposal"
                consultationId={consultationId}
                fields={{ proposal: proposal.id, accept: "yes" }}
              />
              <SubmitButton variant="secondary" disabled={pending}>
                {END_CONSULTATION_LABEL}
              </SubmitButton>
            </form>
          </div>
        </div>
      )}
      {received ? null : (
        <div className="row rz-cluster">
          <Button
            variant="primary"
            disabled={pending}
            onClick={() => setDialog("end")}
          >
            {END_CONSULTATION_LABEL}
          </Button>
          {proposal === null ? (
            isAttorney ? (
              <Button
                variant="secondary"
                disabled={pending}
                onClick={() => setDialog("propose")}
              >
                {PROPOSE_END_LABEL}
              </Button>
            ) : (
              <form action={proposeSubmit}>
                <Hidden command="propose_end" consultationId={consultationId} />
                <SubmitButton variant="secondary" disabled={pending}>
                  {PROPOSE_END_LABEL}
                </SubmitButton>
              </form>
            )
          ) : null}
        </div>
      )}
      {dialog === null ? null : (
        <form
          action={(formData) => {
            setDialog(null);
            (dialog === "propose" ? proposeSubmit : endSubmit)(formData);
          }}
        >
          <Hidden
            command={
              dialog === "propose"
                ? "propose_end"
                : isAttorney
                  ? "end_early"
                  : "client_end"
            }
            consultationId={consultationId}
            fields={isAttorney ? undefined : { confirmed: "yes" }}
          />
          <div className="scrim rz-dlg-scrim">
            <div
              className="modal dlg rz-dlg"
              role="dialog"
              aria-modal="true"
              aria-labelledby="reference-end-title"
              onKeyDown={(event) => {
                if (event.key === "Escape") {
                  setDialog(null);
                }
              }}
            >
              <h2 className="h4 rz-dlg__title" id="reference-end-title">
                {dialog === "propose"
                  ? PROPOSE_END_LABEL
                  : isAttorney
                    ? ATTORNEY_END_TITLE
                    : CLIENT_END_TITLE}
              </h2>
              <div className="rz-dlg__body">
                {isAttorney ? (
                  <>
                    {dialog === "end" ? <p>{ATTORNEY_END_BODY}</p> : null}
                    <p>{attorneyEndRecordLine(minutes)}</p>
                    {reasons}
                  </>
                ) : (
                  <>
                    <p>{clientEndLeft(minutes)}</p>
                    <p>{clientEndRecordLine(minutes)}</p>
                  </>
                )}
              </div>
              <div className="row rz-dlg__acts">
                <Button
                  variant="primary"
                  disabled={pending}
                  autoFocus
                  onClick={() => setDialog(null)}
                >
                  {isAttorney ? KEEP_GOING_LABEL : CONTINUE_LABEL}
                </Button>
                <SubmitButton
                  variant="secondary"
                  disabled={pending || (isAttorney && !reasonValid)}
                >
                  {dialog === "propose"
                    ? PROPOSE_END_LABEL
                    : END_CONSULTATION_LABEL}
                </SubmitButton>
              </div>
            </div>
          </div>
        </form>
      )}
    </div>
  );
}
