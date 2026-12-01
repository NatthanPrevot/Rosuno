// Server-only account standing adapter (DEV-001).
//
// Builds the ports of the centralized post-authentication routing and the
// account frames (src/application/workspace-routing.ts) for one request.
// Every read goes through the request-scoped, unprivileged server client
// (cookie session, publishable key) under the database's own-row policies:
// a fresh read of the request's own Auth user (its id, email address,
// confirmation time and the registration path hint recorded in its user
// metadata, exactly as reported), and that account's own User, Staff
// Profile, Attorney Profile and Client profile, keyed only by the verified
// account id and the User row it names. The staff requests for more
// information are the existing exact-key read of the shared, server-only
// professional boundary (P3-003), which alone reads the privileged
// credential; this module never sees a credential or a privileged client.
// Nothing is written, cached or shared between requests, nothing the browser
// sends is read, and every call is bounded in time: anything that fails,
// throws or is too slow is unreadable, with no provider detail.

import {
  rowsResultOf,
  UNREADABLE_ROWS,
  withinDeadline,
} from "../../application/professional-identity.ts";
import {
  REGISTRATION_PATH_KEY,
  STANDING_ATTORNEY_COLUMNS,
  STANDING_CLIENT_COLUMNS,
  STANDING_STAFF_COLUMNS,
  STANDING_USER_COLUMNS,
  type AccountStandingReads,
  type AccountStandingSources,
  type IdentityAccountRead,
  type InformationRequestReads,
} from "../../application/workspace-routing.ts";
import {
  CALL_DEADLINE_MS,
  checkDeadline,
  createDefaultRequestClient,
  type RequestClientSource,
} from "../professional/professional-request-client.ts";
import { createBoundedProfessionalProvisioning } from "../professional/attorney-professional-adapter.ts";
import { SUPABASE_SERVER_SESSION_SOURCE } from "./server-session-source.ts";

const UNREADABLE_ACCOUNT: IdentityAccountRead = Object.freeze({
  kind: "unreadable",
});

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

// One own data field of the user metadata object, or undefined.
function metadataField(metadata: unknown, key: string): unknown {
  if (!isRecord(metadata)) {
    return undefined;
  }
  const descriptor = Object.getOwnPropertyDescriptor(metadata, key);
  return descriptor !== undefined && "value" in descriptor
    ? descriptor.value
    : undefined;
}

export function createAccountStandingReads(
  clientSource: RequestClientSource = createDefaultRequestClient,
  deadlineMs: number = CALL_DEADLINE_MS,
): () => Promise<AccountStandingReads | null> {
  checkDeadline(deadlineMs);
  return async () => {
    const client = await withinDeadline(clientSource, null, deadlineMs);
    if (client === null) {
      return null;
    }
    const bounded = (work: () => Promise<unknown>) =>
      withinDeadline(
        async () =>
          rowsResultOf(
            (await work()) as {
              readonly data: unknown;
              readonly error: unknown;
            },
          ),
        UNREADABLE_ROWS,
        deadlineMs,
      );
    const own =
      (table: string, columns: readonly string[], key: string) =>
      (id: string) =>
        bounded(() =>
          Promise.resolve(
            client.from(table).select(columns.join(", ")).eq(key, id).limit(2),
          ),
        );
    return Object.freeze({
      currentAccount: () =>
        withinDeadline(
          async (): Promise<IdentityAccountRead> => {
            const { data, error } = await client.auth.getUser();
            if (error !== null || !isRecord(data?.user)) {
              return UNREADABLE_ACCOUNT;
            }
            return Object.freeze({
              kind: "user",
              id: data.user.id,
              email: data.user.email,
              emailConfirmedAt: data.user.email_confirmed_at,
              registrationPath: metadataField(
                data.user.user_metadata,
                REGISTRATION_PATH_KEY,
              ),
            });
          },
          UNREADABLE_ACCOUNT,
          deadlineMs,
        ),
      usersOf: own("users", STANDING_USER_COLUMNS, "auth_user_id"),
      staffProfilesOf: own("staff_profiles", STANDING_STAFF_COLUMNS, "user_id"),
      attorneyProfilesOf: own(
        "attorney_profiles",
        STANDING_ATTORNEY_COLUMNS,
        "user_id",
      ),
      clientProfilesOf: own(
        "client_profiles",
        STANDING_CLIENT_COLUMNS,
        "user_id",
      ),
    } satisfies AccountStandingReads);
  };
}

// The staff requests for more information, from the shared professional
// boundary's existing exact-key read, or null when it is not bound.
export function createInformationRequestReads(
  provisioning = createBoundedProfessionalProvisioning(),
): () => Promise<InformationRequestReads | null> {
  return async () => {
    const port = await provisioning();
    if (port === null || typeof port !== "object") {
      return null;
    }
    const declines = port.declinesOf;
    return Object.freeze({
      informationRequestsOf: (attorneyId: string) =>
        port.informationRequestsOf(attorneyId),
      // DEV-001 release 5: the application's decline, when the port has it.
      ...(declines === undefined
        ? {}
        : { declinesOf: (attorneyId: string) => declines(attorneyId) }),
    } satisfies InformationRequestReads);
  };
}

// Routing and the account frames: the standing without the requests.
export const ACCOUNT_STANDING_SOURCES: AccountStandingSources = Object.freeze({
  session: SUPABASE_SERVER_SESSION_SOURCE,
  reads: createAccountStandingReads(),
});

// The application status and account pages: the standing with the requests.
export const ACCOUNT_STANDING_WITH_REQUESTS: AccountStandingSources =
  Object.freeze({
    session: SUPABASE_SERVER_SESSION_SOURCE,
    reads: createAccountStandingReads(),
    informationRequests: createInformationRequestReads(),
  });
