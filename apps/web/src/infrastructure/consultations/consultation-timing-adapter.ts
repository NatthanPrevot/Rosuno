// DEV-001 release 6 staging fixes, phase P2: the consultation timing reads
// and commands over the request's own Supabase client (consultation_join,
// consultation_presence_tick, the client's report, start, stop and recovery
// choice, the reasoned early end, the client's End, the end-by-agreement
// proposal and the timing views).
//
// A separate module beside consultation-adapter.ts (whose reads and commands
// stay as they are for the legacy model). Each function is called by its
// literal name exactly once in this module (the reasoned early end through
// the completion adapter, which owns that function's one literal call).
// Every call is bounded in time; an
// answer is read strictly (a scalar outcome or exactly one row with an
// "outcome"); a database error inside the call means it rolled back
// ("rejected"); anything else is unreadable. Nothing is logged but the
// operation name and the failure class.

import { resolveAttorneyWorkspaceAccess } from "../../application/attorney-access.ts";
import { verifiedClientOf } from "../../application/client-intake.ts";
import { bindEnvironment } from "../../application/environment-binding.ts";
import type {
  TimingAdmission,
  TimingArguments,
  TimingCallAnswer,
  TimingCommand,
  TimingPort,
  TimingSources,
} from "../../application/consultation-timing.ts";
import {
  rowsOf,
  rowsResultOf,
  UNREADABLE_ROWS,
  withinDeadline,
  type RowsResult,
} from "../../application/professional-identity.ts";
import { CLIENT_INTAKE_SOURCES } from "../client/client-intake-adapter.ts";
import { endEarlyCall } from "./completion-adapter.ts";
import { CLIENT_CONSULTATION_SOURCES } from "./consultation-adapter.ts";
import { readEnvironmentConfiguration } from "../environment/environment-configuration.ts";
import { ATTORNEY_PRINCIPAL_SOURCE } from "../identity/attorney-principal-source.ts";
import { SUPABASE_SERVER_SESSION_SOURCE } from "../identity/server-session-source.ts";
import { errorFieldsOf } from "../observability/log.ts";
import { logRequestEvent } from "../observability/request-log.ts";
import {
  CALL_DEADLINE_MS,
  checkDeadline,
  createDefaultRequestClient,
  type RequestClient,
  type RequestClientSource,
} from "../professional/professional-request-client.ts";

const CALL_FAILED = "consultation.timing_call_failed";
const SQLSTATE = /^[0-9A-Z]{5}$/;
const OUTCOME = /^[a-z][a-z0-9_]{1,63}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const REJECTED: TimingCallAnswer = Object.freeze({ kind: "rejected" });
const UNREADABLE: TimingCallAnswer = Object.freeze({ kind: "unreadable" });

function ownField(value: unknown, key: string): unknown {
  if (value === null || typeof value !== "object") {
    return undefined;
  }
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  return descriptor !== undefined && "value" in descriptor
    ? descriptor.value
    : undefined;
}

function rejectedCall(result: unknown): boolean {
  const code = ownField(ownField(result, "error"), "code");
  const status = ownField(result, "status");
  return (
    typeof code === "string" &&
    SQLSTATE.test(code) &&
    !code.startsWith("08") &&
    !code.startsWith("57P") &&
    typeof status === "number" &&
    status >= 400 &&
    status <= 599
  );
}

type Named = Record<string, unknown>;

// Each command's function, called by its literal name exactly once in this
// module (the reasoned early end through the completion adapter, which owns
// that function's one literal call), and its exact row columns (null: a text
// scalar).
const COMMANDS: Readonly<
  Record<
    TimingCommand,
    {
      readonly name: string;
      readonly columns: readonly string[] | null;
      readonly args: (args: TimingArguments) => Named | null;
      readonly send: (
        client: RequestClient,
        named: Named,
      ) => PromiseLike<unknown>;
    }
  >
> = Object.freeze({
  join: {
    name: "consultation_join",
    columns: ["outcome", "state", "problem"],
    args: (a) => consultation(a),
    send: (client, named) => client.rpc("consultation_join", named),
  },
  tick: {
    name: "consultation_presence_tick",
    columns: ["outcome", "state", "changed"],
    args: (a) => consultation(a),
    send: (client, named) => client.rpc("consultation_presence_tick", named),
  },
  report_absence: {
    name: "consultation_report_absence",
    columns: null,
    args: (a) => consultation(a),
    send: (client, named) => client.rpc("consultation_report_absence", named),
  },
  client_start: {
    name: "consultation_client_start",
    columns: ["outcome", "problem", "started_at"],
    args: (a) => consultation(a),
    send: (client, named) => client.rpc("consultation_client_start", named),
  },
  stop_waiting: {
    name: "consultation_stop_waiting",
    columns: null,
    args: (a) => consultation(a),
    send: (client, named) => client.rpc("consultation_stop_waiting", named),
  },
  recovery_choice: {
    name: "consultation_record_recovery_choice",
    columns: null,
    args: (a) =>
      a.choice === undefined
        ? null
        : { ...consultation(a), p_choice: a.choice },
    send: (client, named) =>
      client.rpc("consultation_record_recovery_choice", named),
  },
  end_early: {
    name: "consultation_timing.end_early",
    columns: ["outcome", "problem", "ended_at"],
    args: (a) => reasoned(a),
    send: (client, named) =>
      endEarlyCall(client, String(named["p_consultation_id"]), {
        code: (named["p_reason_code"] as string | null) ?? null,
        note: (named["p_reason_note"] as string | null) ?? null,
      }),
  },
  client_end: {
    name: "consultation_client_end",
    columns: ["outcome", "problem", "ended_at"],
    args: (a) => ({ ...consultation(a), p_confirmed: a.confirmed === true }),
    send: (client, named) => client.rpc("consultation_client_end", named),
  },
  propose_end: {
    name: "consultation_propose_end",
    columns: ["outcome", "proposal_id"],
    args: (a) => reasoned(a),
    send: (client, named) => client.rpc("consultation_propose_end", named),
  },
  answer_proposal: {
    name: "consultation_answer_end_proposal",
    columns: null,
    args: (a) =>
      a.proposalId === undefined || a.accept === undefined
        ? null
        : { p_proposal_id: a.proposalId, p_accept: a.accept },
    send: (client, named) =>
      client.rpc("consultation_answer_end_proposal", named),
  },
  withdraw_proposal: {
    name: "consultation_withdraw_end_proposal",
    columns: null,
    args: (a) =>
      a.proposalId === undefined ? null : { p_proposal_id: a.proposalId },
    send: (client, named) =>
      client.rpc("consultation_withdraw_end_proposal", named),
  },
});

function consultation(args: TimingArguments): { p_consultation_id: string } {
  return { p_consultation_id: args.consultationId ?? "" };
}

function reasoned(args: TimingArguments): Record<string, unknown> {
  return {
    ...consultation(args),
    p_reason_code: args.reasonCode ?? null,
    p_reason_note: args.reasonNote ?? null,
  };
}

// One command's answer read strictly.
export function timingAnswerOf(
  result: unknown,
  columns: readonly string[] | null,
): TimingCallAnswer {
  if (ownField(result, "error") !== null) {
    return rejectedCall(result) ? REJECTED : UNREADABLE;
  }
  const data = ownField(result, "data");
  if (columns === null) {
    return typeof data === "string" && OUTCOME.test(data)
      ? Object.freeze({ kind: "answer", outcome: data, changed: false })
      : UNREADABLE;
  }
  if (!Array.isArray(data) || data.length !== 1) {
    return UNREADABLE;
  }
  const row: unknown = data[0];
  if (
    row === null ||
    typeof row !== "object" ||
    Array.isArray(row) ||
    Object.keys(row).length !== columns.length ||
    !columns.every((key) => Object.hasOwn(row, key))
  ) {
    return UNREADABLE;
  }
  const outcome = ownField(row, "outcome");
  const changed = ownField(row, "changed");
  return typeof outcome === "string" && OUTCOME.test(outcome)
    ? Object.freeze({ kind: "answer", outcome, changed: changed === true })
    : UNREADABLE;
}

async function logged<T extends { readonly kind: string }>(
  operation: string,
  deadlineMs: number,
  fallback: T,
  call: () => Promise<{ readonly answer: T; readonly failure: unknown }>,
): Promise<T> {
  const expired = Symbol("expired");
  const settled = await withinDeadline<
    { readonly answer: T; readonly failure: unknown } | typeof expired
  >(
    async () => {
      try {
        return await call();
      } catch (error) {
        return { answer: fallback, failure: error };
      }
    },
    expired,
    deadlineMs,
  );
  if (settled === expired) {
    await logRequestEvent("warn", CALL_FAILED, {
      operation,
      outcome: "deadline",
    });
    return fallback;
  }
  if (settled.answer.kind !== "answer" && settled.answer.kind !== "rows") {
    await logRequestEvent("warn", CALL_FAILED, {
      operation,
      outcome: settled.answer.kind,
      ...errorFieldsOf(settled.failure),
    });
  }
  return settled.answer;
}

export function createTimingPort(
  clientSource: RequestClientSource = createDefaultRequestClient,
  deadlineMs: number = CALL_DEADLINE_MS,
): () => Promise<TimingPort | null> {
  checkDeadline(deadlineMs);
  return async () => {
    const client: RequestClient | null = await withinDeadline(
      clientSource,
      null,
      deadlineMs,
    );
    if (client === null) {
      return null;
    }
    const read = (
      operation: string,
      call: () => PromiseLike<{
        readonly data: unknown;
        readonly error: unknown;
      }>,
    ): Promise<RowsResult> =>
      logged<RowsResult>(operation, deadlineMs, UNREADABLE_ROWS, async () => {
        const result = await call();
        return { answer: rowsResultOf(result), failure: result.error };
      });
    return Object.freeze({
      view: (consultationId: string) =>
        UUID.test(consultationId)
          ? read("consultation_timing_view", () =>
              client.rpc("consultation_timing_view", {
                p_consultation_id: consultationId,
              }),
            )
          : Promise.resolve(UNREADABLE_ROWS),
      views: (consultationIds: readonly string[]) =>
        consultationIds.every((id) => UUID.test(id))
          ? read("consultation_timing_views", () =>
              client.rpc("consultation_timing_views", {
                p_consultation_ids: [...consultationIds],
              }),
            )
          : Promise.resolve(UNREADABLE_ROWS),
      staffTiming: (consultationId: string) =>
        UUID.test(consultationId)
          ? read("staff_consultation_timing", () =>
              client.rpc("staff_consultation_timing", {
                p_consultation_id: consultationId,
              }),
            )
          : Promise.resolve(UNREADABLE_ROWS),
      staffNote: (consultationId: string) =>
        UUID.test(consultationId)
          ? read("staff_consultation_end_reason_note", () =>
              client.rpc("staff_consultation_end_reason_note", {
                p_consultation_id: consultationId,
              }),
            )
          : Promise.resolve(UNREADABLE_ROWS),
      call: (command: TimingCommand, args: TimingArguments) => {
        const spec = COMMANDS[command];
        const named = spec.args(args);
        const ids = Object.entries(named ?? {}).filter(([key]) =>
          key.endsWith("_id"),
        );
        if (
          named === null ||
          ids.length === 0 ||
          ids.some(
            ([, value]) => typeof value !== "string" || !UUID.test(value),
          )
        ) {
          return Promise.resolve(REJECTED);
        }
        return logged<TimingCallAnswer>(
          spec.name,
          deadlineMs,
          UNREADABLE,
          async () => {
            const result = (await spec.send(client, named)) as {
              readonly error: unknown;
            };
            return {
              answer: timingAnswerOf(result, spec.columns),
              failure: result.error,
            };
          },
        );
      },
    } satisfies TimingPort);
  };
}

const TIMING = createTimingPort();

const SIGN_IN = Object.freeze({ status: "sign-in-required" } as const);
const DENIED = Object.freeze({ status: "denied" } as const);
const UNAVAILABLE = Object.freeze({ status: "unavailable" } as const);

// The deployment's environment binding, read through the consultation
// adapter's own environment accessor (deployment_environment_identity, called
// by its literal name there) over the request's client.
async function environmentBound(): Promise<boolean> {
  try {
    const reads = await CLIENT_CONSULTATION_SOURCES.reads();
    if (reads === null) {
      return false;
    }
    const binding = bindEnvironment(
      rowsOf(await reads.environmentIdentity()),
      readEnvironmentConfiguration(),
    );
    return binding !== "unrecorded" && binding !== "mismatch";
  } catch {
    return false;
  }
}

async function clientAdmission(): Promise<TimingAdmission> {
  const client = await verifiedClientOf(CLIENT_INTAKE_SOURCES);
  if ("clientId" in client) {
    return "granted";
  }
  return client.status === "sign-in-required"
    ? SIGN_IN
    : client.status === "denied"
      ? DENIED
      : UNAVAILABLE;
}

async function attorneyAdmission(): Promise<TimingAdmission> {
  const access = await resolveAttorneyWorkspaceAccess({
    session: SUPABASE_SERVER_SESSION_SOURCE,
    attorney: ATTORNEY_PRINCIPAL_SOURCE,
  });
  if (access.status === "sign-in-required") {
    return SIGN_IN;
  }
  if (access.status === "denied") {
    return DENIED;
  }
  return access.status === "granted" ? "granted" : UNAVAILABLE;
}

export const CLIENT_TIMING_SOURCES: TimingSources = Object.freeze({
  admit: clientAdmission,
  bound: environmentBound,
  timing: TIMING,
});

export const ATTORNEY_TIMING_SOURCES: TimingSources = Object.freeze({
  admit: attorneyAdmission,
  bound: environmentBound,
  timing: TIMING,
});

// Staff: the database decides the capability on every read
// (manage_consultation_operations for the Consultation's jurisdiction); the
// page has already passed the staff step-up gate and the staff record read.
export const STAFF_TIMING_SOURCES: Pick<TimingSources, "timing" | "bound"> =
  Object.freeze({
    bound: environmentBound,
    timing: TIMING,
  });
