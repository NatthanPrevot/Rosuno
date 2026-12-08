// DEV-001 release 6 staging fixes, phase P3: the time-change commands and
// reads over the request's own Supabase client (client_request_time_change,
// attorney_decide_time_change, client_withdraw_time_change,
// client_time_change_starts, consultation_time_change_states,
// attorney_time_changes and staff_consultation_time_changes; DEV-001
// release 6 staging fixes, P3 limitations: attorney_consultation_client_zones
// and attorney_released_times).
//
// Each function is called by its literal name exactly once in this module.
// Every call is bounded in time; a command's answer is read strictly
// (exactly one row with exactly its own columns); a database error inside
// the call means it rolled back ("rejected"); anything else is unreadable.
// No privileged credential or client is used here and nothing reads a table
// directly: the database decides the actor, the participant, the aal2
// session (the attorney's decision and reads) and the capability (staff).
// Nothing is logged but the operation name and the failure class.

import { resolveAttorneyWorkspaceAccess } from "../../application/attorney-access.ts";
import { verifiedClientOf } from "../../application/client-intake.ts";
import { bindEnvironment } from "../../application/environment-binding.ts";
import {
  rowsOf,
  rowsResultOf,
  UNREADABLE_ROWS,
  withinDeadline,
  type RowsResult,
} from "../../application/professional-identity.ts";
import type {
  TimeChangeAdmission,
  TimeChangeArguments,
  TimeChangeCallAnswer,
  TimeChangeCommand,
  TimeChangePort,
  TimeChangeSources,
} from "../../application/time-changes.ts";
import { CLIENT_INTAKE_SOURCES } from "../client/client-intake-adapter.ts";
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

const CALL_FAILED = "consultation.time_change_call_failed";
const SQLSTATE = /^[0-9A-Z]{5}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const REJECTED: TimeChangeCallAnswer = Object.freeze({ kind: "rejected" });
const UNREADABLE: TimeChangeCallAnswer = Object.freeze({ kind: "unreadable" });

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
// module, its exact row columns and the column the answer's "at" comes from.
const COMMANDS: Readonly<
  Record<
    TimeChangeCommand,
    {
      readonly name: string;
      readonly columns: readonly string[];
      readonly at: string | null;
      readonly args: (args: TimeChangeArguments) => Named | null;
      readonly send: (
        client: RequestClient,
        named: Named,
      ) => PromiseLike<unknown>;
    }
  >
> = Object.freeze({
  request: {
    name: "client_request_time_change",
    columns: ["outcome", "problem", "time_change_id", "respond_by"],
    at: "respond_by",
    args: (a) =>
      a.consultationId === undefined || a.newStart === undefined
        ? null
        : { p_consultation_id: a.consultationId, p_new_start: a.newStart },
    send: (client, named) => client.rpc("client_request_time_change", named),
  },
  decide: {
    name: "attorney_decide_time_change",
    columns: ["outcome", "problem", "booking_id", "starts_at"],
    at: "starts_at",
    args: (a) =>
      a.timeChangeId === undefined || a.decision === undefined
        ? null
        : { p_time_change_id: a.timeChangeId, p_decision: a.decision },
    send: (client, named) => client.rpc("attorney_decide_time_change", named),
  },
  withdraw: {
    name: "client_withdraw_time_change",
    columns: ["outcome", "problem"],
    at: null,
    args: (a) =>
      a.timeChangeId === undefined
        ? null
        : { p_time_change_id: a.timeChangeId },
    send: (client, named) => client.rpc("client_withdraw_time_change", named),
  },
});

const OUTCOME = /^[a-z][a-z0-9_]{1,63}$/;

// One command's answer read strictly.
export function timeChangeAnswerOf(
  result: unknown,
  columns: readonly string[],
  atColumn: string | null,
): TimeChangeCallAnswer {
  if (ownField(result, "error") !== null) {
    return rejectedCall(result) ? REJECTED : UNREADABLE;
  }
  const data = ownField(result, "data");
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
  const problem = ownField(row, "problem");
  const at = atColumn === null ? null : ownField(row, atColumn);
  if (
    typeof outcome !== "string" ||
    !OUTCOME.test(outcome) ||
    !(problem === null || typeof problem === "string") ||
    !(at === null || typeof at === "string")
  ) {
    return UNREADABLE;
  }
  return Object.freeze({
    kind: "answer",
    outcome,
    problem: problem as string | null,
    at: at as string | null,
  });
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

export function createTimeChangePort(
  clientSource: RequestClientSource = createDefaultRequestClient,
  deadlineMs: number = CALL_DEADLINE_MS,
): () => Promise<TimeChangePort | null> {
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
      states: (consultationIds: readonly string[]) =>
        consultationIds.length > 0 &&
        consultationIds.length <= 50 &&
        consultationIds.every((id) => UUID.test(id))
          ? read("consultation_time_change_states", () =>
              client.rpc("consultation_time_change_states", {
                p_consultation_ids: [...consultationIds],
              }),
            )
          : Promise.resolve(UNREADABLE_ROWS),
      starts: (consultationId: string, from: string, to: string) =>
        UUID.test(consultationId)
          ? read("client_time_change_starts", () =>
              client.rpc("client_time_change_starts", {
                p_consultation_id: consultationId,
                p_from: from,
                p_to: to,
              }),
            )
          : Promise.resolve(UNREADABLE_ROWS),
      attorneyChanges: () =>
        read("attorney_time_changes", () =>
          client.rpc("attorney_time_changes"),
        ),
      staffChanges: (consultationId: string) =>
        UUID.test(consultationId)
          ? read("staff_consultation_time_changes", () =>
              client.rpc("staff_consultation_time_changes", {
                p_consultation_id: consultationId,
              }),
            )
          : Promise.resolve(UNREADABLE_ROWS),
      clientZones: (consultationIds: readonly string[]) =>
        consultationIds.length > 0 &&
        consultationIds.length <= 100 &&
        consultationIds.every((id) => UUID.test(id))
          ? read("attorney_consultation_client_zones", () =>
              client.rpc("attorney_consultation_client_zones", {
                p_consultation_ids: [...consultationIds],
              }),
            )
          : Promise.resolve(UNREADABLE_ROWS),
      releasedTimes: (from: string, to: string) =>
        read("attorney_released_times", () =>
          client.rpc("attorney_released_times", { p_from: from, p_to: to }),
        ),
      call: (command: TimeChangeCommand, args: TimeChangeArguments) => {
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
        return logged<TimeChangeCallAnswer>(
          spec.name,
          deadlineMs,
          UNREADABLE,
          async () => {
            const result = (await spec.send(client, named)) as {
              readonly error: unknown;
            };
            return {
              answer: timeChangeAnswerOf(result, spec.columns, spec.at),
              failure: result.error,
            };
          },
        );
      },
    } satisfies TimeChangePort);
  };
}

const PORT = createTimeChangePort();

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

async function clientAdmission(): Promise<TimeChangeAdmission> {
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

async function attorneyAdmission(): Promise<TimeChangeAdmission> {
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

export const CLIENT_TIME_CHANGE_SOURCES: TimeChangeSources = Object.freeze({
  admit: clientAdmission,
  bound: environmentBound,
  port: PORT,
});

export const ATTORNEY_TIME_CHANGE_SOURCES: TimeChangeSources = Object.freeze({
  admit: attorneyAdmission,
  bound: environmentBound,
  port: PORT,
});

// Staff: the database decides the capability on every read
// (manage_consultation_operations for the Consultation's jurisdiction); the
// page has already passed the staff step-up gate and the staff record read.
export const STAFF_TIME_CHANGE_SOURCES: Pick<TimeChangeSources, "port"> =
  Object.freeze({ port: PORT });
