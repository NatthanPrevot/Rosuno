// DEV-001 registration, identity and routing tests.
//
// The centralized post-authentication routing module, the account standing
// it reads, the registration path hint the sign-up form records and the
// protected pages' sign-in continuation run against isolated, synthetic
// session, Auth and database stand-ins. The server-only account standing
// adapter runs against a recording stand-in of the request-scoped client.
// No real provider, account, credential, network or database is contacted,
// and every value here is synthetic test data.

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { pathToFileURL } from "node:url";

import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";

import {
  AGREEMENT_FIELD,
  AGREEMENT_VALUE,
  NAME_MAXIMUM_CODE_POINTS,
  REGISTRATION_PATH_FIELD,
  registerClientAccount,
  validateRegistrationDetails,
} from "../src/application/client-registration.ts";
import {
  CONTINUATION_FIELD,
  continuationOf,
  protectedContinuationOf,
  signInPathTo,
} from "../src/application/sign-in-continuation.ts";
import {
  ATTORNEY_DESTINATIONS,
  REGISTRATION_PATH_KEY,
  WORKSPACE_DESTINATIONS,
  accountSummaryOf,
  informationRequestsOf,
  registrationPathOf,
  resolveAccountStanding,
  resolveWorkspaceDestination,
  signInDestinationOf,
  workspaceDestinationOf,
  workspacesOf,
} from "../src/application/workspace-routing.ts";
import { createAccountStandingReads } from "../src/infrastructure/identity/account-standing-source.ts";
// DEV-001 pass 7: each page names its own route to the step-up gate.
import { stepUpGateOf, stepUpPrefixOf } from "./step-up-gate-pins.mjs";
import { writeAppLink, writeStrokeIcon } from "./app-link-fixture.mjs";

const appRoot = new URL("../", import.meta.url);

function read(relativePath) {
  return readFileSync(new URL(relativePath, appRoot), "utf8");
}

// Synthetic, test-only values. None is a real account or credential.
const SUBJECT = "00000000-0000-4000-8000-0000000000d1";
const OTHER = "00000000-0000-4000-8000-0000000000d2";
const USER_ID = "00000000-0000-4000-8000-0000000010d1";
const STAFF_ID = "00000000-0000-4000-8000-0000000020d1";
const ATTORNEY_ID = "00000000-0000-4000-8000-0000000030d1";
const CLIENT_ID = "00000000-0000-4000-8000-0000000040d1";
const AUDIT_ID = "00000000-0000-4000-8000-0000000050d1";
const EMAIL = "member@synthetic.invalid";
const CONFIRMED_AT = "2026-11-20T00:00:00Z";
const NAME = "Synthetic Member";

const rows = (list) => ({ kind: "rows", rows: list });
const UNREADABLE = Object.freeze({ kind: "unreadable" });

// One synthetic account and its records, answered through the standing
// ports; every call is recorded in order.
function world({
  subject = SUBJECT,
  account = {},
  user = {},
  staff = null,
  attorney = null,
  client = { id: CLIENT_ID, user_id: USER_ID },
  requests = [],
  overrides = {},
} = {}) {
  const calls = [];
  const theAccount = {
    kind: "user",
    id: SUBJECT,
    email: EMAIL,
    emailConfirmedAt: CONFIRMED_AT,
    registrationPath: undefined,
    ...account,
  };
  const theUser =
    user === null
      ? null
      : {
          id: USER_ID,
          auth_user_id: SUBJECT,
          display_name: NAME,
          account_state: "active",
          ...user,
        };
  const reads = {
    currentAccount: async () => {
      calls.push(["currentAccount"]);
      return theAccount;
    },
    usersOf: async (accountId) => {
      calls.push(["usersOf", accountId]);
      return rows(theUser === null ? [] : [theUser]);
    },
    staffProfilesOf: async (userId) => {
      calls.push(["staffProfilesOf", userId]);
      return rows(
        staff === null ? [] : [{ id: STAFF_ID, user_id: USER_ID, ...staff }],
      );
    },
    attorneyProfilesOf: async (userId) => {
      calls.push(["attorneyProfilesOf", userId]);
      return rows(
        attorney === null
          ? []
          : [{ id: ATTORNEY_ID, user_id: USER_ID, ...attorney }],
      );
    },
    clientProfilesOf: async (userId) => {
      calls.push(["clientProfilesOf", userId]);
      return rows(client === null ? [] : [client]);
    },
    ...overrides,
  };
  const informationRequests = {
    informationRequestsOf: async (attorneyId) => {
      calls.push(["informationRequestsOf", attorneyId]);
      return Array.isArray(requests) ? rows(requests) : requests;
    },
  };
  return {
    calls,
    sources: {
      session: {
        currentSubject: async () => {
          calls.push(["session"]);
          if (subject instanceof Error) {
            throw subject;
          }
          return subject;
        },
      },
      reads: async () => reads,
    },
    withRequests: {
      session: {
        currentSubject: async () => {
          calls.push(["session"]);
          return subject;
        },
      },
      reads: async () => reads,
      informationRequests: async () => informationRequests,
    },
  };
}

function request(message, at = "2026-11-22T10:00:00Z", id = AUDIT_ID) {
  return {
    id,
    occurred_at: at,
    action_code: "attorney_information_requested",
    after_snapshot: { message_to_applicant: message },
  };
}

// A ready standing for the pure matrix.
function ready(overrides = {}) {
  return {
    status: "ready",
    email: EMAIL,
    displayName: NAME,
    accountState: "active",
    registrationPath: "client",
    staff: false,
    client: true,
    attorney: null,
    informationRequests: [],
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// The routing matrix
// ---------------------------------------------------------------------------

test("DWR-1. the routing matrix: each standing lands on exactly one fixed destination, staff first, then the attorney standing, then the attorney entry's hint, then the home page", () => {
  // DEV-001 release 4 (pass 15c; the owner's directive on routing): a client
  // lands on the home page; an unreadable standing, an account without a
  // Rosuno User and an inactive account land on the neutral account page,
  // never on a workspace. The attorney and staff destinations are unchanged.
  const cases = [
    [{ status: "sign-in-required" }, "/sign-in"],
    [{ status: "unavailable" }, "/account"],
    [ready({ accountState: null, client: false }), "/account"],
    [ready({ accountState: "pending_verification" }), "/auth/confirm"],
    [ready({ accountState: "suspended" }), "/account"],
    [ready({ accountState: "closed" }), "/account"],
    [ready(), "/"],
    [ready({ client: false }), "/"],
    [ready({ registrationPath: "attorney" }), "/attorney/apply"],
    [ready({ registrationPath: "attorney", client: false }), "/attorney/apply"],
    [ready({ attorney: "in-progress" }), "/attorney/professional"],
    [ready({ attorney: "more-information" }), "/attorney/professional"],
    [ready({ attorney: "under-review" }), "/attorney/application"],
    // DEV-001 pass 7 (O1): an approved attorney lands on the Overview.
    [ready({ attorney: "approved" }), "/attorney/dashboard"],
    [ready({ attorney: "suspended" }), "/attorney/application"],
    [ready({ attorney: "removed" }), "/attorney/application"],
    // The hint never outranks an attorney profile's own standing.
    [
      ready({ attorney: "approved", registrationPath: "attorney" }),
      "/attorney/dashboard",
    ],
    [
      ready({ attorney: "under-review", registrationPath: "client" }),
      "/attorney/application",
    ],
    // Staff is the highest role, whatever else the account holds.
    [ready({ staff: true }), "/staff"],
    [ready({ staff: true, attorney: "approved" }), "/staff"],
    [ready({ staff: true, registrationPath: "attorney" }), "/staff"],
    // A suspended or closed account holds no workspace, whatever it holds.
    [ready({ accountState: "suspended", staff: true }), "/account"],
  ];
  for (const [standing, destination] of cases) {
    assert.equal(
      workspaceDestinationOf(standing),
      destination,
      JSON.stringify(standing),
    );
    assert.ok(WORKSPACE_DESTINATIONS.includes(destination));
  }
  assert.deepEqual(Object.keys(ATTORNEY_DESTINATIONS), [
    "in-progress",
    "more-information",
    "under-review",
    "approved",
    "suspended",
    "removed",
  ]);
  assert.ok(Object.isFrozen(WORKSPACE_DESTINATIONS));
  assert.ok(Object.isFrozen(ATTORNEY_DESTINATIONS));
  // Every destination is a fixed first-party path (DEV-001 pass 15c: the
  // home page "/" among them).
  for (const destination of WORKSPACE_DESTINATIONS) {
    assert.match(destination, /^\/(?:[a-z][a-z/-]*)?$/);
  }
});

test("DWR-2. resolved end to end: the owner's defect (attorney entry, confirmed email, no profile yet) lands on the attorney application, never the client workspace; every refusal fails closed", async () => {
  const cases = [
    // The reported defect: an account created through the attorney entry,
    // email confirmed, no attorney profile yet.
    [{ account: { registrationPath: "attorney" } }, "/attorney/apply"],
    [{ account: { registrationPath: "client" } }, "/"],
    [{}, "/"],
    [{ attorney: { profile_state: "applicant" } }, "/attorney/professional"],
    [{ attorney: { profile_state: "under_review" } }, "/attorney/application"],
    // DEV-001 pass 7 (O1): the Overview.
    [{ attorney: { profile_state: "approved" } }, "/attorney/dashboard"],
    [{ attorney: { profile_state: "suspended" } }, "/attorney/application"],
    [{ attorney: { profile_state: "removed" } }, "/attorney/application"],
    [{ staff: { staff_state: "active" } }, "/staff"],
    [
      {
        staff: { staff_state: "deactivated" },
        attorney: { profile_state: "approved" },
      },
      "/attorney/dashboard",
    ],
    [{ user: { account_state: "pending_verification" } }, "/auth/confirm"],
    [{ user: { account_state: "suspended" } }, "/account"],
    [{ user: null }, "/account"],
    // Signed out: sign-in. Anything unreadable: the neutral account page.
    [{ subject: null }, "/sign-in"],
    [{ subject: new Error("synthetic") }, "/account"],
    [{ account: { id: OTHER } }, "/account"],
    [{ attorney: { profile_state: "verified" } }, "/account"],
    [{ overrides: { usersOf: async () => UNREADABLE } }, "/account"],
  ];
  for (const [options, destination] of cases) {
    const w = world(options);
    assert.equal(
      await resolveWorkspaceDestination(w.sources),
      destination,
      JSON.stringify(options, (_k, v) => (v instanceof Error ? "error" : v)),
    );
  }
  // A signed-out request is sent to sign-in before any port is built, even
  // where none can be.
  assert.equal(
    await resolveWorkspaceDestination({
      session: { currentSubject: async () => null },
      reads: async () => null,
    }),
    "/sign-in",
  );
  // An unbuildable port is unavailable, never signed in or out.
  assert.equal(
    await resolveWorkspaceDestination({
      session: { currentSubject: async () => SUBJECT },
      reads: async () => null,
    }),
    "/account",
  );
  assert.equal(
    await resolveWorkspaceDestination({
      session: { currentSubject: async () => SUBJECT },
      reads: async () => {
        throw new Error("synthetic");
      },
    }),
    "/account",
  );
});

// ---------------------------------------------------------------------------
// The account standing
// ---------------------------------------------------------------------------

test("DWR-3. the standing reads the account's own records by exact keys, strictly, and the routing never reads the staff requests", async () => {
  const w = world({
    staff: { staff_state: "active" },
    attorney: { profile_state: "applicant" },
    requests: [request("Please add your licence number.")],
  });
  const standing = await resolveAccountStanding(w.sources);
  assert.deepEqual(standing, {
    status: "ready",
    email: EMAIL,
    registrationPath: "client",
    displayName: NAME,
    accountState: "active",
    staff: true,
    client: true,
    attorney: "in-progress",
    informationRequests: [],
  });
  assert.ok(Object.isFrozen(standing));
  assert.deepEqual(w.calls, [
    ["session"],
    ["currentAccount"],
    ["usersOf", SUBJECT],
    ["staffProfilesOf", USER_ID],
    ["attorneyProfilesOf", USER_ID],
    ["clientProfilesOf", USER_ID],
  ]);
  // A signed-out request reads nothing but the session.
  const out = world({ subject: null });
  assert.deepEqual(await resolveAccountStanding(out.sources), {
    status: "sign-in-required",
  });
  assert.deepEqual(out.calls, [["session"]]);
  // An unconfirmed address holds nothing, and no record is read.
  const unconfirmed = world({ account: { emailConfirmedAt: null } });
  const view = await resolveAccountStanding(unconfirmed.sources);
  assert.equal(view.status, "ready");
  assert.equal(view.accountState, null);
  assert.equal(view.staff || view.client || view.attorney !== null, false);
  assert.deepEqual(unconfirmed.calls, [["session"], ["currentAccount"]]);
  // Anything repeated, foreign, malformed or of an unknown state is
  // unavailable as a whole.
  const unavailable = [
    { account: { id: OTHER } },
    { account: { email: "" } },
    { account: { email: undefined } },
    { user: { auth_user_id: OTHER } },
    { user: { account_state: "verified" } },
    { user: { display_name: 7 } },
    { user: { role: "staff" } },
    { staff: { staff_state: "boss" } },
    { staff: { user_id: OTHER } },
    { attorney: { profile_state: "verified" } },
    { attorney: { user_id: OTHER } },
    { client: { id: CLIENT_ID, user_id: OTHER } },
    { client: { id: "not-a-uuid", user_id: USER_ID } },
    {
      overrides: {
        usersOf: async () =>
          rows([
            {
              id: USER_ID,
              auth_user_id: SUBJECT,
              display_name: null,
              account_state: "active",
            },
            {
              id: OTHER,
              auth_user_id: SUBJECT,
              display_name: null,
              account_state: "active",
            },
          ]),
      },
    },
    { overrides: { currentAccount: async () => UNREADABLE } },
    {
      overrides: {
        clientProfilesOf: async () => {
          throw new Error("synthetic");
        },
      },
    },
  ];
  for (const options of unavailable) {
    assert.deepEqual(
      await resolveAccountStanding(world(options).sources),
      { status: "unavailable" },
      JSON.stringify(options),
    );
  }
});

test("DWR-4. the staff requests for more information are read only where the page shows them, only for the applicant stage, and make it more information needed", async () => {
  const messages = world({
    attorney: { profile_state: "applicant" },
    requests: [
      request("Older request.", "2026-11-20T10:00:00Z"),
      request(
        "Please add your licence number.",
        "2026-11-22T10:00:00Z",
        "00000000-0000-4000-8000-0000000050d2",
      ),
      // A row without a message for the applicant is not a request shown.
      {
        id: "00000000-0000-4000-8000-0000000050d3",
        occurred_at: "2026-11-23T10:00:00Z",
        action_code: "attorney_information_requested",
        after_snapshot: {},
      },
    ],
  });
  const standing = await resolveAccountStanding(messages.withRequests);
  assert.equal(standing.attorney, "more-information");
  assert.deepEqual(standing.informationRequests, [
    {
      requestedAt: "2026-11-22T10:00:00Z",
      message: "Please add your licence number.",
    },
    { requestedAt: "2026-11-20T10:00:00Z", message: "Older request." },
  ]);
  assert.deepEqual(messages.calls.at(-1), [
    "informationRequestsOf",
    ATTORNEY_ID,
  ]);
  assert.equal(workspaceDestinationOf(standing), "/attorney/professional");
  // No request: the application is in progress.
  const none = world({ attorney: { profile_state: "applicant" } });
  assert.equal(
    (await resolveAccountStanding(none.withRequests)).attorney,
    "in-progress",
  );
  // Another stage never reads them.
  for (const state of ["under_review", "approved", "suspended", "removed"]) {
    const other = world({ attorney: { profile_state: state } });
    await resolveAccountStanding(other.withRequests);
    assert.equal(
      other.calls.some(([name]) => name === "informationRequestsOf"),
      false,
      state,
    );
  }
  // An unreadable or foreign request read is unavailable.
  for (const requests of [
    UNREADABLE,
    [{ ...request("x"), action_code: "attorney_claim_recorded" }],
    [{ ...request("x"), id: "not-a-uuid" }],
    [{ ...request("x"), extra: true }],
  ]) {
    const broken = world({
      attorney: { profile_state: "applicant" },
      requests,
    });
    assert.deepEqual(await resolveAccountStanding(broken.withRequests), {
      status: "unavailable",
    });
  }
  assert.equal(informationRequestsOf(UNREADABLE), null);
});

test("DWR-5. the registration path hint is exactly 'attorney' or the default client path, and it confers nothing: no role, profile, verification, eligibility or bookability", async () => {
  assert.equal(registrationPathOf("attorney"), "attorney");
  for (const value of [
    undefined,
    null,
    "client",
    "Attorney",
    " attorney",
    "staff",
    ["attorney"],
    { attorney: true },
    1,
  ]) {
    assert.equal(registrationPathOf(value), "client", String(value));
  }
  assert.equal(REGISTRATION_PATH_KEY, "rosuno_registration_path");
  const w = world({
    account: { registrationPath: "attorney" },
    client: { id: CLIENT_ID, user_id: USER_ID },
  });
  const standing = await resolveAccountStanding(w.sources);
  assert.equal(standing.registrationPath, "attorney");
  assert.equal(standing.staff, false);
  assert.equal(standing.attorney, null);
  assert.equal(standing.client, true);
  // The only effect is the start link: the application decides afresh.
  assert.deepEqual(workspacesOf(standing), [
    {
      role: "attorney",
      href: "/attorney/apply",
      label: "Attorney application",
    },
    { role: "client", href: "/client", label: "Client workspace" },
  ]);
  // Role and access never come from it: the attorney principal source, the
  // application and every attorney page read the Attorney Profile only.
  for (const file of [
    "src/infrastructure/identity/attorney-principal-source.ts",
    "src/application/attorney-application.ts",
    "src/application/attorney-access.ts",
    "src/application/session-assurance.ts",
  ]) {
    assert.doesNotMatch(
      read(file),
      /rosuno_registration_path|registrationPath|user_metadata/,
      file,
    );
  }
});

// ---------------------------------------------------------------------------
// Several roles and the account frames
// ---------------------------------------------------------------------------

test("DWR-6. an account with several roles lands on the highest one and sees links to its other workspaces; each area names the role it is used as", () => {
  const all = ready({ staff: true, attorney: "under-review" });
  assert.deepEqual(
    workspacesOf(all).map((link) => [link.role, link.href, link.label]),
    [
      ["staff", "/staff", "Staff workspace"],
      ["attorney", "/attorney/application", "Attorney application"],
      ["client", "/client", "Client workspace"],
    ],
  );
  assert.equal(workspaceDestinationOf(all), workspacesOf(all)[0].href);
  // DEV-001 release 5 (pass 16e; hosted E2E D1 and O4, the owner's
  // directive: administrators must not appear as clients) re-pin, equally
  // strict: the staff and attorney frames list no client workspace (the
  // account page lists it, from workspacesOf above); the client area still
  // lists the other workspaces.
  assert.deepEqual(accountSummaryOf(all, "staff"), {
    email: EMAIL,
    displayName: NAME,
    role: "Staff account",
    standing: null,
    standingHref: null,
    workspaces: [
      { href: "/attorney/application", label: "Attorney application" },
    ],
  });
  assert.deepEqual(accountSummaryOf(all, "attorney"), {
    email: EMAIL,
    displayName: NAME,
    role: "Attorney account",
    standing: "Application under review",
    standingHref: "/attorney/application",
    workspaces: [{ href: "/staff", label: "Staff workspace" }],
  });
  assert.deepEqual(accountSummaryOf(all, "client"), {
    email: EMAIL,
    displayName: NAME,
    role: "Client account",
    standing: null,
    standingHref: null,
    workspaces: [
      { href: "/staff", label: "Staff workspace" },
      { href: "/attorney/application", label: "Attorney application" },
    ],
  });
  // A client-only account in the attorney area is named a client account,
  // with its way back; the account pages name the highest role.
  const client = ready();
  assert.deepEqual(accountSummaryOf(client, "attorney"), {
    email: EMAIL,
    displayName: NAME,
    role: "Client account",
    standing: null,
    standingHref: null,
    workspaces: [],
  });
  assert.equal(accountSummaryOf(all, null).role, "Staff account");
  const approved = ready({ attorney: "approved" });
  assert.deepEqual(workspacesOf(approved)[0], {
    role: "attorney",
    // DEV-001 pass 7 (O1): the Overview.
    href: "/attorney/dashboard",
    label: "Attorney workspace",
  });
  assert.equal(accountSummaryOf(approved, "attorney").standing, null);
  assert.equal(
    workspacesOf(ready({ attorney: "suspended" }))[0].label,
    "Attorney status",
  );
  // No summary without a readable signed-in standing; a suspended account
  // holds no workspace and says so.
  assert.equal(accountSummaryOf({ status: "sign-in-required" }, null), null);
  assert.equal(accountSummaryOf({ status: "unavailable" }, null), null);
  const suspended = accountSummaryOf(
    ready({ accountState: "suspended", staff: true }),
    "staff",
  );
  assert.equal(suspended.role, "Signed-in account");
  assert.equal(suspended.standing, "Suspended");
  assert.deepEqual(suspended.workspaces, []);
  assert.equal(
    accountSummaryOf(ready({ accountState: null }), "client").standing,
    "Setup not finished",
  );
});

test("DWR-7. the account strip is drawn by each signed-in area's layout from the standing, offers only fixed links and the existing sign-out, and decides no access", () => {
  const strip = read("app/account/strip.tsx");
  assert.ok(
    strip.includes(
      // DEV-001 (hosted E2E D6): with the requests for more information,
      // so the strip's label matches the application page.
      // DEV-001 release 6 (pass 18b) re-pin: the standing read once, for the
      // summary and the account avatar menu's destinations.
      "const standing = await resolveAccountStanding(ACCOUNT_STANDING_WITH_REQUESTS);\n  const summary = accountSummaryOf(standing, area);\n  const links = accountMenuLinksOf(standing, area);",
    ),
  );
  assert.equal(strip.match(/resolveAccountStanding\(/g).length, 1);
  assert.match(
    strip,
    /import \{ signOut \} from "\.\.\/sign-in\/actions\.ts";/,
  );
  // DEV-001 pass 8 re-pin: the client and attorney layouts also hand the
  // strip the notification bell, drawn only from their notification center's
  // own unread count (checked in dev-001-pass8); the account layout's strip
  // is unchanged.
  for (const [file, area, strip] of [
    [
      "app/attorney/layout.tsx",
      '"attorney"',
      // DEV-001 release 6 (pass 18b) re-pin: and the area's notification
      // center, listed in the account avatar menu.
      '<SignedInStrip area="attorney" notifications={ <Suspense fallback={null}> <AttorneyBell /> </Suspense> } notificationsHref="/attorney/notifications" />',
    ],
    ["app/account/layout.tsx", "{null}", "<SignedInStrip area={null} />"],
  ]) {
    const code = read(file);
    assert.ok(code.replace(/\s+/g, " ").includes(strip), file);
    assert.equal(code.match(/<SignedInStrip\b/g).length, 1, file);
    assert.ok(code.includes(`area=${area}`), file);
    assert.ok(code.includes("await connection();"), file);
    assert.doesNotMatch(
      code,
      /redirect|searchParams|params|headers\(|cookies\(|resolveStaffHome|requireSteppedUp/,
      file,
    );
  }
  // DEV-001 release 6 (pass 17b2) re-pin (Client.dc.html and Main.dc.html,
  // CX-01): the client layout draws no strip; for the client its open
  // requests read admits, it reads the same standing through the request's
  // own session for the shell's header and navigation (the account's name,
  // email address and initials; the bell is checked in dev-001-pass8), and
  // decides no access.
  {
    const client = read("app/client/layout.tsx");
    const flatClient = client.replace(/\s+/g, " ");
    assert.doesNotMatch(client, /SignedInStrip/);
    // DEV-001 release 6 (pass 18b) re-pin: the same one read, held for the
    // account avatar menu's destinations too.
    assert.ok(
      flatClient.includes(
        'const standing = open.status === "ready" ? await resolveAccountStanding(ACCOUNT_STANDING_SOURCES) : null; const summary = standing === null ? null : accountSummaryOf(standing, "client");',
      ),
    );
    assert.equal(client.match(/resolveAccountStanding\(/g).length, 1);
    assert.ok(client.includes("await connection();"));
    assert.doesNotMatch(
      client,
      /redirect|searchParams|params|headers\(|cookies\(|resolveStaffHome|requireSteppedUp/,
    );
  }
  // DEV-001 release 6 pass 18d re-pin: one plain strip (no staff home) and
  // one carrying the staff bell (with a staff home); two in all, both staff.
  assert.equal(
    read("app/staff/layout.tsx").match(/<SignedInStrip area="staff" \/>/g)
      .length,
    1,
  );
  assert.equal(
    read("app/staff/layout.tsx").match(
      /<SignedInStrip\s+area="staff"\s+notifications=\{/g,
    ).length,
    1,
  );
  assert.equal(
    read("app/staff/layout.tsx").match(/<SignedInStrip\b/g).length,
    2,
  );
  const presentation = read("src/presentation/account-strip.tsx");
  // DEV-001 release 6 (pass 17a): its one import is the interface's
  // first-party link (fixed links still, now opened by the App Router) and
  // the sign-out button that is busy while the existing sign-out runs.
  // DEV-001 release 6 (pass 18b) re-pin (the owner's direction: an account
  // avatar menu in place of Account and Sign out): the strip draws the menu
  // its caller built (and the bell) and links only the standing's own fixed
  // page; the Account link and the existing sign-out form are the menu's
  // (src/presentation/account-menu.tsx), whose only imports are the router's
  // path, React, its view's type and the interface's first-party link.
  assert.deepEqual(
    [...presentation.matchAll(/^import .*$/gm)].map((m) => m[0]),
    ['import { AppLink } from "./app-link.tsx";'],
  );
  assert.deepEqual(
    [...presentation.matchAll(/href="([^"]+)"/g)].map((m) => m[1]),
    [],
  );
  assert.doesNotMatch(presentation, /signOut|<form\b/);
  assert.doesNotMatch(presentation, /style=|dangerouslySetInnerHTML|data-rz/);
  const menu = read("src/presentation/account-menu.tsx");
  assert.deepEqual(
    [...menu.matchAll(/^import .*$/gm)].map((m) => m[0]),
    [
      'import { usePathname } from "next/navigation";',
      "import {",
      'import type { AccountMenuView } from "./account-menu-view.ts";',
      'import { AppLink, FormSubmit } from "./app-link.tsx";',
    ],
  );
  assert.ok(
    menu
      .replace(/\s+/g, " ")
      .includes(
        '<form className="rz-am__out" action={signOut}> <FormSubmit className="rz-am__item rz-am__signout" role="menuitem" tabIndex={-1} > Sign out </FormSubmit> </form>',
      ),
  );
  assert.equal(menu.match(/<form\b/g).length, 1);
  assert.deepEqual(
    [...menu.matchAll(/href="([^"]+)"/g)].map((m) => m[1]),
    ["/account"],
  );
  assert.doesNotMatch(
    menu,
    /style=|dangerouslySetInnerHTML|data-rz|fetch\(|localStorage|sessionStorage/,
  );
});

// ---------------------------------------------------------------------------
// Registration intent persistence
// ---------------------------------------------------------------------------

function form(entries) {
  const data = new FormData();
  for (const [name, value] of entries) {
    data.append(name, value);
  }
  return data;
}

const PHRASE = "synthetic phrase 7f3a";
const BASE = [
  ["email", EMAIL],
  ["password", PHRASE],
  ["confirm_password", PHRASE],
  ["first_name", "Synthetic"],
  ["last_name", "Member"],
  [AGREEMENT_FIELD, AGREEMENT_VALUE],
];

function recordingRegistration() {
  const calls = [];
  const provisioning = {
    createAccount: async (...args) => {
      calls.push(["createAccount", ...args]);
      return {
        kind: "created",
        account: { id: SUBJECT, email: EMAIL, emailConfirmedAt: undefined },
      };
    },
    readAccount: async (accountId) => {
      calls.push(["readAccount", accountId]);
      return {
        kind: "account",
        account: { id: SUBJECT, email: EMAIL, emailConfirmedAt: undefined },
      };
    },
    usersOf: async (accountId) => {
      calls.push(["usersOf", accountId]);
      return rows(
        calls.some(([name]) => name === "insertPendingUser")
          ? [
              {
                id: USER_ID,
                auth_user_id: SUBJECT,
                account_state: "pending_verification",
              },
            ]
          : [],
      );
    },
    insertPendingUser: async (...args) => {
      calls.push(["insertPendingUser", ...args]);
      return rows([
        {
          id: USER_ID,
          auth_user_id: SUBJECT,
          account_state: "pending_verification",
        },
      ]);
    },
    clientProfilesOf: async (userId) => {
      calls.push(["clientProfilesOf", userId]);
      return rows([{ id: CLIENT_ID, user_id: userId }]);
    },
    insertClientProfile: async (userId) => {
      calls.push(["insertClientProfile", userId]);
      return rows([{ id: CLIENT_ID, user_id: userId }]);
    },
    activatePendingUser: async () => rows([]),
  };
  const dispatch = {
    requestSignupConfirmation: async (email) => {
      calls.push(["requestSignupConfirmation", email]);
      return true;
    },
  };
  return {
    calls,
    sources: {
      abuseControl: { decide: async () => "allow" },
      provisioning: async () => provisioning,
      dispatch: async () => dispatch,
    },
  };
}

test("DWR-8. the attorney entry's registration records the hint 'attorney' on account creation and the display name on the pending User, through the same secure registration and fixed result", async () => {
  const attorney = recordingRegistration();
  assert.deepEqual(
    await registerClientAccount(
      attorney.sources,
      form([...BASE, [REGISTRATION_PATH_FIELD, "attorney"]]),
    ),
    { status: "submitted" },
  );
  assert.deepEqual(attorney.calls.slice(0, 4), [
    ["createAccount", { email: EMAIL, password: PHRASE }, "attorney"],
    ["readAccount", SUBJECT],
    ["usersOf", SUBJECT],
    // DEV-001 release 5 (20261210050000): with the first and last names
    // kept apart beside the joined display name.
    [
      "insertPendingUser",
      SUBJECT,
      "Synthetic Member",
      { firstName: "Synthetic", lastName: "Member" },
    ],
  ]);
  // The same User and Client profile are provisioned on either entry: the
  // account is canonical, and only the hint differs.
  assert.deepEqual(
    attorney.calls.slice(4).map(([name]) => name),
    [
      "usersOf",
      "insertClientProfile",
      "clientProfilesOf",
      "usersOf",
      "requestSignupConfirmation",
    ],
  );
  const client = recordingRegistration();
  assert.deepEqual(await registerClientAccount(client.sources, form(BASE)), {
    status: "submitted",
  });
  assert.equal(client.calls[0][2], "client");
  // DEV-001 release 4: the client selection card posts "client", which is
  // the client path.
  const chosen = recordingRegistration();
  await registerClientAccount(
    chosen.sources,
    form([...BASE, [REGISTRATION_PATH_FIELD, "client"]]),
  );
  assert.equal(chosen.calls[0][2], "client");
  // Any other, repeated or foreign value is the default client path.
  for (const extra of [
    [[REGISTRATION_PATH_FIELD, "staff"]],
    [[REGISTRATION_PATH_FIELD, "Attorney"]],
    [
      [REGISTRATION_PATH_FIELD, "attorney"],
      [REGISTRATION_PATH_FIELD, "attorney"],
    ],
    [["role", "attorney"]],
    [["account_type", "attorney"]],
  ]) {
    const other = recordingRegistration();
    await registerClientAccount(other.sources, form([...BASE, ...extra]));
    assert.equal(other.calls[0][2], "client", JSON.stringify(extra));
  }
  // The hint is written only as user metadata under its one key.
  const provisioning = read(
    "src/infrastructure/identity/registration-provisioning.ts",
  );
  assert.equal(
    provisioning.match(
      /user_metadata: \{ \[REGISTRATION_PATH_KEY\]: registrationPath \},/g,
    ).length,
    1,
  );
  assert.doesNotMatch(provisioning, /app_metadata/);
  // DEV-001 release 4: the sign-up page posts it; the attorney entry
  // (path=attorney) starts on the attorney path and either path can be
  // chosen. DEV-001 release 6 (pass 17c1) re-pin: one hidden field of the
  // form's own path (client or attorney), switched by the account type's one
  // button; the server page reads the query once (path and the booking
  // continuation), and path alone chooses where the form starts.
  const page = read("app/sign-up/form.tsx");
  assert.equal(page.match(/name=\{REGISTRATION_PATH_FIELD\}/g).length, 1);
  assert.match(
    page,
    /<input\n\s+type="hidden"\n\s+name=\{REGISTRATION_PATH_FIELD\}\n\s+value=\{path\}\n\s+\/>/,
  );
  assert.match(page, /const \[path, setPath\] = useState\(initialPath\);/);
  assert.match(
    page,
    /onClick=\{\(\) => setPath\(attorneyPath \? "client" : "attorney"\)\}/,
  );
  assert.match(
    read("app/sign-up/page.tsx"),
    /const query = await searchParams;\n\s+const queryPath = query\.path === "attorney" \? "attorney" : "client";/,
  );
  assert.match(page, /const attorneyPath = path === "attorney";/);
});

test("DWR-9. the design's names and acknowledgment are required and checked on the server before the abuse control or any provider is asked; no date of birth or age is asked", async () => {
  const valid = validateRegistrationDetails(form(BASE));
  // DEV-001 release 5: and the two names as typed, kept apart.
  assert.deepEqual(valid, {
    ok: true,
    value: {
      displayName: "Synthetic Member",
      registrationPath: "client",
      firstName: "Synthetic",
      lastName: "Member",
    },
  });
  assert.equal(
    validateRegistrationDetails(
      form([
        ["first_name", "  Ana María "],
        ["last_name", "\tO’Neil-Ng "],
        [AGREEMENT_FIELD, AGREEMENT_VALUE],
      ]),
    ).value.displayName,
    "Ana María O’Neil-Ng",
  );
  const cases = [
    [[], ["first_name", "last_name", "agreement"]],
    [
      [
        ["first_name", "   "],
        ["last_name", "Member"],
        [AGREEMENT_FIELD, AGREEMENT_VALUE],
      ],
      ["first_name"],
    ],
    [
      [
        ["first_name", "Syn\u0000thetic"],
        ["last_name", "Member"],
        [AGREEMENT_FIELD, AGREEMENT_VALUE],
      ],
      ["first_name"],
    ],
    [
      [
        ["first_name", "Synthetic"],
        ["last_name", "a".repeat(NAME_MAXIMUM_CODE_POINTS + 1)],
        [AGREEMENT_FIELD, AGREEMENT_VALUE],
      ],
      ["last_name"],
    ],
    [
      [
        ["first_name", "Synthetic"],
        ["first_name", "Again"],
        ["last_name", "Member"],
        [AGREEMENT_FIELD, AGREEMENT_VALUE],
      ],
      ["first_name"],
    ],
    [
      [
        ["first_name", "Synthetic"],
        ["last_name", "Member"],
        [AGREEMENT_FIELD, "on"],
      ],
      ["agreement"],
    ],
    [
      [
        ["first_name", "Synthetic"],
        ["last_name", "Member"],
        [AGREEMENT_FIELD, AGREEMENT_VALUE],
        [AGREEMENT_FIELD, AGREEMENT_VALUE],
      ],
      ["agreement"],
    ],
  ];
  for (const [entries, fields] of cases) {
    const result = validateRegistrationDetails(form(entries));
    assert.equal(result.ok, false);
    assert.deepEqual(Object.keys(result.fieldErrors), fields);
  }
  assert.deepEqual(validateRegistrationDetails(form([])).fieldErrors, {
    first_name: ["Enter your first name."],
    last_name: ["Enter your last name."],
    agreement: ["Please agree to continue."],
  });
  // A form without the acknowledgment never reaches the abuse control.
  const asked = [];
  const state = await registerClientAccount(
    {
      abuseControl: {
        decide: async (attempt) => {
          asked.push(attempt);
          return "allow";
        },
      },
      provisioning: async () => null,
      dispatch: async () => null,
    },
    form(BASE.filter(([name]) => name !== AGREEMENT_FIELD)),
  );
  assert.deepEqual(state, {
    status: "invalid",
    fieldErrors: { agreement: ["Please agree to continue."] },
  });
  assert.deepEqual(asked, []);
  // Data minimization: no date of birth or age field exists (an owner and
  // counsel decision).
  for (const file of [
    "app/sign-up/page.tsx",
    // DEV-001 release 6 (pass 17c1): and the page's client form.
    "app/sign-up/form.tsx",
    "src/application/client-registration.ts",
  ]) {
    assert.doesNotMatch(read(file), /birth|\bdob\b|\bage\b/i, file);
  }
});

// ---------------------------------------------------------------------------
// The standing adapter
// ---------------------------------------------------------------------------

// A recording stand-in of the request-scoped server client.
function recordingClient(user, tables = {}) {
  const calls = [];
  return {
    calls,
    client: {
      auth: {
        getUser: async (...args) => {
          calls.push(["getUser", ...args]);
          return { data: { user }, error: null };
        },
      },
      from: (table) => {
        const call = [table];
        calls.push(call);
        const chain = {
          select: (columns) => {
            call.push(["select", columns]);
            return chain;
          },
          eq: (column, value) => {
            call.push(["eq", column, value]);
            return chain;
          },
          limit: (count) => {
            call.push(["limit", count]);
            return Promise.resolve({ data: tables[table] ?? [], error: null });
          },
        };
        return chain;
      },
    },
  };
}

test("DWR-10. the standing adapter reads the request's own Auth user (with the hint from its user metadata) and the four own-row records by exact keys through the request's own client", async () => {
  const recording = recordingClient(
    {
      id: SUBJECT,
      email: EMAIL,
      email_confirmed_at: CONFIRMED_AT,
      user_metadata: { rosuno_registration_path: "attorney", other: "x" },
      app_metadata: { role: "staff" },
    },
    {
      users: [
        {
          id: USER_ID,
          auth_user_id: SUBJECT,
          display_name: NAME,
          account_state: "active",
        },
      ],
    },
  );
  const reads = await createAccountStandingReads(
    async () => recording.client,
  )();
  assert.deepEqual(await reads.currentAccount(), {
    kind: "user",
    id: SUBJECT,
    email: EMAIL,
    emailConfirmedAt: CONFIRMED_AT,
    registrationPath: "attorney",
  });
  await reads.usersOf(SUBJECT);
  await reads.staffProfilesOf(USER_ID);
  await reads.attorneyProfilesOf(USER_ID);
  await reads.clientProfilesOf(USER_ID);
  assert.deepEqual(recording.calls, [
    ["getUser"],
    [
      "users",
      ["select", "id, auth_user_id, display_name, account_state"],
      ["eq", "auth_user_id", SUBJECT],
      ["limit", 2],
    ],
    [
      "staff_profiles",
      ["select", "id, user_id, staff_state"],
      ["eq", "user_id", USER_ID],
      ["limit", 2],
    ],
    [
      "attorney_profiles",
      ["select", "id, user_id, profile_state"],
      ["eq", "user_id", USER_ID],
      ["limit", 2],
    ],
    [
      "client_profiles",
      ["select", "id, user_id"],
      ["eq", "user_id", USER_ID],
      ["limit", 2],
    ],
  ]);
  // No metadata, or metadata without the key, is no hint.
  const plain = recordingClient({
    id: SUBJECT,
    email: EMAIL,
    email_confirmed_at: CONFIRMED_AT,
  });
  const plainReads = await createAccountStandingReads(
    async () => plain.client,
  )();
  assert.equal((await plainReads.currentAccount()).registrationPath, undefined);
  // No client: no port.
  assert.equal(await createAccountStandingReads(async () => null)(), null);
  // The adapter holds no privileged credential and writes nothing.
  const adapter = read(
    "src/infrastructure/identity/account-standing-source.ts",
  );
  assert.doesNotMatch(
    adapter,
    /ROSUNO_SUPABASE_ADMIN_KEY|service_role|createClient\b|\.insert\(|\.update\(|\.upsert\(|\.delete\(|\.rpc\(|app_metadata/,
  );
});

// ---------------------------------------------------------------------------
// The protected pages' continuation and the confirmation's completion
// ---------------------------------------------------------------------------

test("DWR-11. a protected page's own path is a checked continuation: signed-out visitors sign in and return to it, and nothing else becomes a destination", () => {
  for (const [value, expected] of [
    ["/workspace", "/workspace"],
    ["/client", "/client"],
    ["/client/settings", "/client/settings"],
    ["/attorney/apply", "/attorney/apply"],
    ["/attorney/application", "/attorney/application"],
    ["/staff/verification", "/staff/verification"],
    ["/account", "/account"],
    [`/client/consultations/${SUBJECT}`, `/client/consultations/${SUBJECT}`],
    [`/attorney/requests/${SUBJECT}`, `/attorney/requests/${SUBJECT}`],
  ]) {
    assert.equal(protectedContinuationOf(value), expected, value);
    assert.equal(continuationOf(value), expected, value);
    assert.equal(
      signInDestinationOf(form([[CONTINUATION_FIELD, value]])),
      expected,
      value,
    );
  }
  for (const value of [
    "/",
    "",
    "//evil.invalid",
    "/clientx",
    "/client/",
    "/client//settings",
    "/client/../staff",
    "/client/./settings",
    "/client?next=/",
    "/client#x",
    "/client/Settings",
    "/client/settings%2F",
    `/client/consultations/${SUBJECT.toUpperCase()}`,
    "/client/a/b/c/d",
    "/sign-in",
    "/auth/confirm",
    "https://evil.invalid/client",
    "/attorneys/x",
    ` /client`,
    "/client\n",
    `/client/${"a".repeat(41)}`,
    undefined,
    null,
    ["/client"],
  ]) {
    assert.equal(protectedContinuationOf(value), null, String(value));
    assert.equal(continuationOf(value), null, String(value));
    if (typeof value === "string") {
      assert.equal(
        signInDestinationOf(form([[CONTINUATION_FIELD, value]])),
        "/workspace",
        value,
      );
    }
  }
  assert.equal(
    signInPathTo("/attorney/application"),
    "/sign-in?continuation=%2Fattorney%2Fapplication",
  );
  assert.equal(signInPathTo("/elsewhere"), "/sign-in");
});

test("DWR-12. the confirmation's completion and finish step, and every sign-in without a continuation, go to the one routing route", () => {
  const confirm = read("app/auth/confirm/route.ts");
  assert.ok(confirm.includes('return redirectTo("/workspace", origin);'));
  assert.doesNotMatch(confirm, /redirectTo\("\/", origin\)/);
  const workspace = read("app/workspace/page.tsx");
  assert.ok(
    workspace.includes(
      "redirect(await resolveWorkspaceDestination(ACCOUNT_STANDING_SOURCES));",
    ),
  );
  assert.match(
    read("app/sign-in/actions.ts"),
    /import \{ signInDestinationOf \} from "\.\.\/\.\.\/src\/application\/workspace-routing\.ts";/,
  );
  assert.equal(signInDestinationOf(form([])), "/workspace");
});

// ---------------------------------------------------------------------------
// The application status page, rendered from its own source
// ---------------------------------------------------------------------------

function transpile(source, fileName) {
  const output = ts.transpileModule(source, {
    fileName,
    reportDiagnostics: true,
    compilerOptions: {
      jsx: ts.JsxEmit.ReactJSX,
      module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.ES2022,
      verbatimModuleSyntax: true,
    },
  });
  assert.deepEqual(output.diagnostics, [], fileName);
  return output.outputText;
}

// Points each import of a transpiled module at its target; every import
// must have one and every target must be used.
function relink(code, targets) {
  const seen = new Set();
  const linked = code.replace(
    /(\bfrom\s+|\bimport\s+)"([^"]+)"/g,
    (_match, keyword, specifier) => {
      assert.ok(Object.hasOwn(targets, specifier), specifier);
      seen.add(specifier);
      return `${keyword}"${targets[specifier]}"`;
    },
  );
  assert.deepEqual([...seen].sort(), Object.keys(targets).sort());
  return linked;
}

const statusDirectory = mkdtempSync(join(tmpdir(), "rosuno-dev-001-status-"));
after(() => rmSync(statusDirectory, { recursive: true, force: true }));
const statusTarget = (name) => pathToFileURL(join(statusDirectory, name)).href;
const statusWrite = (name, text) =>
  writeFileSync(join(statusDirectory, name), text);
const jsxRuntime = import.meta.resolve("react/jsx-runtime");
// DEV-001 release 4: the status cards' own reads (the professional setup,
// the practice areas, the application history and, once approved, the
// offers and the schedule) answer nothing usable here, so each card says it
// cannot be shown and nothing is claimed; tests/m4-routes.test.mjs renders
// them with records.
statusWrite(
  "wiring.mjs",
  `export const wiring = { sources: null, log: [] };
export const ACCOUNT_STANDING_WITH_REQUESTS = Object.freeze({
  session: { currentSubject: () => wiring.sources.session.currentSubject() },
  reads: () => wiring.sources.reads(),
  informationRequests: () => wiring.sources.informationRequests(),
});
const UNUSABLE = Object.freeze({
  session: { currentSubject: async () => { throw new Error("synthetic"); } },
  account: { currentAccount: async () => ({ kind: "unreadable" }) },
  attorney: { currentAttorney: async () => { throw new Error("synthetic"); } },
  reads: async () => null,
  provisioning: async () => null,
  writes: async () => null,
  directory: async () => null,
  clock: () => 0,
  environment: () => ({}),
});
export const ATTORNEY_PROFESSIONAL_SOURCES = UNUSABLE;
export const PRACTICE_AREA_SOURCES = UNUSABLE;
export const OFFER_SOURCES = UNUSABLE;
export const ATTORNEY_SCHEDULE_SOURCES = UNUSABLE;
// DEV-001 release 5 (pass 16b): the photo, read only once the professional
// setup answered (never here).
export const ATTORNEY_PHOTO_SOURCES = UNUSABLE;
// DEV-001 release 6 (pass 18a): the activation read, unusable here (the
// checklist then says listing can't be checked, and offers no Go live).
export const ACTIVATION_SOURCES = Object.freeze({ port: async () => null });
`,
);
// DEV-001 release 6 (pass 18a): Go live and Pause are offered only where
// the activation read allows it, which it never does here; the stand-ins
// say so if they ever are.
statusWrite(
  "activation-form.mjs",
  `export function GoLiveForm() { throw new Error("not reached"); }
export function PauseListingForm() { throw new Error("not reached"); }
`,
);
statusWrite(
  "next-server.mjs",
  `import { wiring } from "./wiring.mjs";
export async function connection() { wiring.log.push("connection"); }
`,
);
statusWrite(
  "gate.mjs",
  `import { wiring } from "./wiring.mjs";
export async function requireSteppedUp(kind) {
  if (kind !== "attorney") { throw new Error("unexpected principal kind"); }
  wiring.log.push("gate");
}
export async function attorneyTwoStepState() {
  wiring.log.push("two-step");
  return "on";
}
`,
);
// DEV-001 release 6 (pass 17a): and the first-party link they render.
const statusAppLink = writeAppLink(statusDirectory);
// DEV-001 release 6 staging fixes (r6fix-2): and the line icon the attorney
// workspace draws.
const statusStrokeIcon = writeStrokeIcon(statusDirectory);
for (const [name, path, more] of [
  ["design-system.mjs", "src/presentation/design-system.tsx", {}],
  [
    "attorney-workspace.mjs",
    "src/presentation/attorney-workspace.tsx",
    { "./stroke-icon.tsx": statusStrokeIcon },
  ],
  ["applicant-frame.mjs", "src/presentation/applicant-frame.tsx", {}],
]) {
  statusWrite(
    name,
    relink(transpile(read(path), path), {
      "react/jsx-runtime": jsxRuntime,
      "./app-link.tsx": statusAppLink,
      ...more,
    }),
  );
}
// DEV-001 release 6 (pass 18a): the activation panel, drawn for real.
statusWrite(
  "activation-panel.mjs",
  relink(
    transpile(
      read("src/presentation/activation-panel.tsx"),
      "src/presentation/activation-panel.tsx",
    ),
    {
      "react/jsx-runtime": jsxRuntime,
      "./design-system.tsx": statusTarget("design-system.mjs"),
      "../application/activation-checklist.ts": new URL(
        "src/application/activation-checklist.ts",
        appRoot,
      ).href,
    },
  ),
);
statusWrite(
  "local-time.mjs",
  relink(
    transpile(
      read("src/presentation/local-time.tsx"),
      "src/presentation/local-time.tsx",
    ),
    {
      react: import.meta.resolve("react"),
      "react/jsx-runtime": jsxRuntime,
    },
  ),
);
const real = (path) => new URL(path, appRoot).href;
statusWrite(
  "page.mjs",
  relink(
    transpile(
      read("app/attorney/application/page.tsx"),
      "app/attorney/application/page.tsx",
    ),
    {
      "react/jsx-runtime": jsxRuntime,
      "next/server": statusTarget("next-server.mjs"),
      "../../../src/application/attorney-photo.ts": real(
        "src/application/attorney-photo.ts",
      ),
      "../../../src/application/attorney-professional.ts": real(
        "src/application/attorney-professional.ts",
      ),
      "../../../src/application/attorney-schedule.ts": real(
        "src/application/attorney-schedule.ts",
      ),
      "../../../src/application/consultation-offers.ts": real(
        "src/application/consultation-offers.ts",
      ),
      "../../../src/application/information-request-items.ts": real(
        "src/application/information-request-items.ts",
      ),
      "../../../src/application/marketplace-activation.ts": real(
        "src/application/marketplace-activation.ts",
      ),
      "../../../src/application/practice-areas.ts": real(
        "src/application/practice-areas.ts",
      ),
      "../../../src/application/workspace-routing.ts": real(
        "src/application/workspace-routing.ts",
      ),
      "../../../src/infrastructure/identity/account-standing-source.ts":
        statusTarget("wiring.mjs"),
      "../../../src/infrastructure/offers/consultation-offer-adapter.ts":
        statusTarget("wiring.mjs"),
      "../../../src/infrastructure/professional/attorney-photo-adapter.ts":
        statusTarget("wiring.mjs"),
      "../../../src/infrastructure/professional/attorney-professional-adapter.ts":
        statusTarget("wiring.mjs"),
      "../../../src/infrastructure/professional/practice-area-adapter.ts":
        statusTarget("wiring.mjs"),
      "../../../src/infrastructure/professional/marketplace-activation-adapter.ts":
        statusTarget("wiring.mjs"),
      "../../../src/infrastructure/scheduling/attorney-schedule-adapter.ts":
        statusTarget("wiring.mjs"),
      "../../../src/presentation/applicant-frame.tsx": statusTarget(
        "applicant-frame.mjs",
      ),
      "../../../src/presentation/attorney-workspace.tsx": statusTarget(
        "attorney-workspace.mjs",
      ),
      "../../../src/presentation/design-system.tsx":
        statusTarget("design-system.mjs"),
      "../../../src/presentation/local-time.tsx":
        statusTarget("local-time.mjs"),
      "../../../src/presentation/practice-area-labels.ts": real(
        "src/presentation/practice-area-labels.ts",
      ),
      "../../../src/presentation/activation-facts.ts": real(
        "src/presentation/activation-facts.ts",
      ),
      "../../../src/presentation/activation-panel.tsx": statusTarget(
        "activation-panel.mjs",
      ),
      "../../account/gate.ts": statusTarget("gate.mjs"),
      "../activation-form.tsx": statusTarget("activation-form.mjs"),
    },
  ),
);
const { wiring: statusWiring } = await import(statusTarget("wiring.mjs"));
const statusPage = await import(statusTarget("page.mjs"));

async function renderStatus(options) {
  const w = world(options);
  statusWiring.sources = w.withRequests;
  statusWiring.log.length = 0;
  const html = renderToStaticMarkup(await statusPage.default());
  return {
    html,
    text: html
      .replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ")
      .trim(),
    hrefs: [...html.matchAll(/href="([^"]*)"/g)].map((m) => m[1]),
    log: [...statusWiring.log],
  };
}

// DEV-001 release 4: the design's application frame (Apply.dc.html).
// DEV-001 release 6 (pass 17c1) re-pin: the application frame draws no
// public-site breadcrumb (the owner's directive of 2026-12-01).
const FRAME =
  '<div class="rz l-bgpaper-minh100vh rz-apply"><div class="wrap ap-wrap l-pt32-pb88-mw1200">';
const GATE =
  '<div class="rzw W aw" data-rz="attorney.workspace"><div class="signedout">';

test("DWR-13. the application status page: each stage is a coherent attorney page (the application frame for the stages it admits, the attorney panel otherwise), never a client interface, and it changes nothing", async () => {
  const stages = {
    applicant: {
      title: "Application in progress",
      primary: "/attorney/professional",
    },
    under_review: {
      title: "Application under review",
      // DEV-001 release 6 (pass 18a) re-pin: the sent application's review.
      primary: "/attorney/professional?section=review",
    },
    // DEV-001 pass 7 (O1): the approved application opens the Overview.
    approved: { title: "Application approved", primary: "/attorney/dashboard" },
  };
  for (const [state, expected] of Object.entries(stages)) {
    const page = await renderStatus({ attorney: { profile_state: state } });
    assert.ok(page.html.startsWith(FRAME), state);
    assert.equal(page.html.includes("crumbs"), false, state);
    // DEV-001 release 6 (pass 17c1; DEC-20261201-MFA-ACTIVATION): and the
    // account's two-step sign-in, as the request's own gate answered it.
    assert.deepEqual(page.log, ["connection", "gate", "two-step"], state);
    assert.ok(
      page.html.includes(
        `<h1 class="h2 ap-h1 l-fs38" id="attorney-application-status-title">${expected.title}</h1>`,
      ),
      state,
    );
    assert.ok(page.html.includes('aria-label="Application progress"'), state);
    // DEV-001 release 4: the applicant's own navigation before approval
    // (never the workspace's), and the five status cards in order; here
    // their own reads answer nothing usable, so they claim nothing.
    assert.equal(
      page.html.includes(
        '<nav class="rz-apnav" aria-label="Your application">',
      ),
      state !== "approved",
      state,
    );
    assert.equal(page.html.includes("w-app"), false, state);
    // DEV-001 release 6 (pass 18a) re-pin, equally strict: the activation
    // panel first (its state, the listing and booking lines, the items by
    // who acts), then the application's three cards; fees, hours and Talk
    // Now are the panel's items.
    let at = -1;
    for (const card of [
      "Marketplace activation",
      "Public listing",
      "Consultation booking",
      "From you",
      "1 · Application",
      "2 · Verification",
      "3 · Practice areas",
    ]) {
      const next = page.text.indexOf(card, at + 1);
      assert.ok(next > at, `${state}: ${card}`);
      at = next;
    }
    assert.ok(
      page.html.includes('<h2 class="h4 rz-ap-detailsh">Your application</h2>'),
      state,
    );
    assert.ok(
      page.text.includes(
        "Your licences and insurance can&#x27;t be shown right now.",
      ),
      state,
    );
    assert.ok(
      page.text.includes("Your practice areas can&#x27;t be shown right now."),
      state,
    );
    // DEV-001 release 4 (pass 15c; the owner's directive): nothing is shown
    // as "Locked" to an applicant: weekly hours can be set now, and fees say
    // plainly that they open after approval.
    assert.equal(page.text.includes("Locked"), false, state);
    // DEV-001 release 5 (owner decision register row 31): fees can be
    // prepared before approval and are offered at every stage. DEV-001
    // release 6 (pass 18a) re-pin: the listing line says why nobody sees the
    // profile before approval, and that listing can't be checked when the
    // activation read can't be made.
    assert.equal(page.text.includes("Fees after approval"), false, state);
    assert.equal(
      page.text.includes(
        "Not shown to clients: your application must be approved first.",
      ),
      state !== "approved",
      state,
    );
    assert.equal(
      page.text.includes(
        "Whether you can be listed can&#x27;t be checked right now.",
      ),
      state === "approved",
      state,
    );
    // DEV-001 release 6 (pass 18a) re-pin: "Go live" is now the name of the
    // last step of the status track; the Go live control itself is never
    // offered while the activation read can't be made.
    assert.equal(page.text.includes('value="go_live"'), false, state);
    assert.equal(page.text.includes("Go live again"), false, state);
    assert.ok(page.hrefs.includes("/attorney/offers"), state);
    assert.ok(page.hrefs.includes(expected.primary), state);
    assert.ok(
      page.text.includes(
        "approval of the application alone doesn’t make you visible to clients",
      ),
      state,
    );
    assert.equal(page.html.includes("<form"), false, state);
    // Nothing of the client interface.
    assert.doesNotMatch(page.html, /class="[^"]*\bcx[-\s"]|\/client/, state);
  }
  // More information needed: each request as written, newest first, and the
  // way back to the application.
  const info = await renderStatus({
    attorney: { profile_state: "applicant" },
    requests: [
      request("Older request.", "2026-11-20T10:00:00Z"),
      request(
        "Please add your licence number.",
        "2026-11-22T10:00:00Z",
        "00000000-0000-4000-8000-0000000050d2",
      ),
    ],
  });
  assert.ok(info.html.startsWith(FRAME));
  assert.ok(info.text.includes("More information needed"));
  // DEV-001 release 6 (pass 18a) re-pin: the panel's state, the latest
  // request's item linked to the section it concerns (a licence: Licences &
  // credentials), the messages as written (newest first) and one way to
  // resubmit.
  assert.ok(info.text.includes("Additional information required"));
  assert.ok(info.text.includes("Open licence"));
  assert.ok(info.hrefs.includes("/attorney/professional?section=credentials"));
  assert.ok(
    info.text.indexOf("Please add your licence number.") <
      info.text.indexOf("Older request."),
  );
  assert.ok(info.hrefs.includes("/attorney/professional?section=review"));
  assert.ok(info.text.includes("Review and resubmit"));
  // Suspended and removed: the attorney panel, no workspace navigation.
  for (const [state, title] of [
    ["suspended", "Attorney access suspended"],
    ["removed", "Attorney profile removed"],
  ]) {
    const page = await renderStatus({ attorney: { profile_state: state } });
    assert.ok(page.html.startsWith(GATE), state);
    assert.equal(page.html.includes("<aside"), false, state);
    assert.ok(page.text.includes(title), state);
    assert.ok(
      page.text.includes("Any other access the account has is unchanged"),
    );
    assert.deepEqual(page.hrefs, ["/help", "/client", "/"], state);
  }
  // No application yet: the start link, as the attorney panel.
  const none = await renderStatus({});
  assert.ok(none.html.startsWith(GATE));
  assert.ok(none.text.includes("No attorney application yet"));
  assert.deepEqual(none.hrefs, ["/attorney/apply", "/client"]);
  // Signed out: sign-in that returns here.
  const out = await renderStatus({ subject: null });
  assert.ok(out.html.startsWith(GATE));
  assert.deepEqual(out.hrefs, [
    "/sign-in?continuation=%2Fattorney%2Fapplication",
    "/",
  ]);
  // Unreadable: one fixed message and nothing else.
  const broken = await renderStatus({
    attorney: { profile_state: "verified" },
  });
  assert.ok(broken.html.startsWith(GATE));
  assert.ok(broken.html.includes('role="alert"'));
  assert.deepEqual(broken.hrefs, ["/"]);
});

test("DWR-14. the signed-in site header names no one role's pages, and the application start stays at the current sign-in with a plain prompt about the attorney pages' step-up", () => {
  const chrome = read("src/presentation/site-chrome.tsx");
  const signedIn = chrome.slice(
    chrome.indexOf('{session === "anonymous" ? ('),
    chrome.indexOf("export function SiteFooter"),
  );
  const authenticated = signedIn.slice(signedIn.indexOf(") : ("));
  // DEV-001 release 4 (pass 15c; the owner's directive: administrators never
  // appear as clients): a signed-in staff member's header offers "Admin"
  // (the staff workspace) in place of "Your workspace"; every other signed-in
  // header keeps the fixed workspace route. Neither names a client or
  // attorney page.
  assert.deepEqual(
    [...authenticated.matchAll(/href="([^"]+)"/g)].map((m) => m[1]),
    ["/staff", "/workspace", "/account"],
  );
  // DEV-001 release 6 (pass 17a) re-pin: the same fixed links, now the
  // interface's first-party link.
  assert.ok(
    authenticated
      .replace(/\s+/g, " ")
      .includes(
        '{session === "staff" ? ( <AppLink className="btn btn-quiet btn-sm" href="/staff"> Admin </AppLink> ) : ( <AppLink className="btn btn-quiet btn-sm" href="/workspace"> Your workspace </AppLink> )}',
      ),
  );
  assert.match(authenticated, /<form action=\{signOut\}>/);
  assert.doesNotMatch(authenticated, /\/client|\/attorney/);
  // The start is outside the step-up gate (pinned in step-up-routes S2-R4);
  // every attorney page, the application's included, keeps the gate, and
  // the start state says so before anything is started.
  assert.doesNotMatch(read("app/attorney/apply/actions.ts"), /stepUpRefusal/);
  // DEV-001 release 4: the start is the application's Welcome step, and the
  // start state says plainly what comes after starting. DEV-001 release 6
  // (pass 17c1) re-pin (DEC-20261201-MFA-ACTIVATION): the application is
  // filled in and submitted at the current sign-in, and two-step sign-in is
  // set up while Rosuno reviews it (an account-preparation task).
  const apply = read("app/attorney/apply/page.tsx").replace(/\s+/g, " ");
  assert.ok(
    apply.includes(
      "Starting or submitting an application doesn&apos;t verify or approve you. While Rosuno reviews it, prepare your profile, fees and hours, and set up two-step sign-in.",
    ),
  );
  // DEV-001 pass 7: naming the page's own route.
  assert.ok(
    apply.includes(
      stepUpGateOf("app/attorney/apply/page.tsx").replace(/\s+/g, " ").trim(),
    ),
  );
});

test("DWR-15. DEV-001 release 4: before approval a workspace-framed page shows the applicant's own short navigation, never the workspace sections or Talk Now", async () => {
  const shell = await import(statusTarget("attorney-workspace.mjs"));
  const render = (applicant) =>
    renderToStaticMarkup(
      shell.AttorneyWorkspace({
        section: "profile",
        titleId: "synthetic-title",
        title: "Synthetic",
        applicant,
        children: null,
      }),
    );
  const applicant = render("/attorney/practice-areas");
  const hrefs = [...applicant.matchAll(/href="([^"]*)"/g)].map((m) => m[1]);
  // DEV-001 release 5 (pass 16b) re-pin: the applicant workspace's Overview
  // first, and the phone navigation repeating the same links (only it is
  // shown at 700 px and below).
  const APPLICANT_HREFS = [
    "/attorney/application",
    "/attorney/professional",
    "/attorney/practice-areas",
    "/account/security?to=attorney",
    "/help",
  ];
  assert.deepEqual(hrefs, ["/", ...APPLICANT_HREFS, ...APPLICANT_HREFS]);
  assert.ok(
    applicant.includes(
      '<a class="w-ni on" href="/attorney/practice-areas" aria-current="page">',
    ),
  );
  for (const absent of [
    "Talk Now",
    "aw-talk-switch",
    "aw-requests-count",
    "/attorney/requests",
    "/attorney/earnings",
    "/attorney/schedule",
  ]) {
    assert.equal(applicant.includes(absent), false, absent);
  }
  // An approved attorney keeps the workspace's sections and Talk Now.
  const approved = render(null);
  assert.ok(approved.includes("aw-talk-switch"));
  assert.ok(approved.includes('href="/attorney/requests"'));
  // The practice areas page asks for it exactly before approval, with the
  // way back to the application's practice areas step.
  const page = read("app/attorney/practice-areas/page.tsx");
  assert.ok(page.includes('const applying = view.stage !== "approved";'));
  assert.ok(
    page.includes('applicant={applying ? "/attorney/practice-areas" : null}'),
  );
  assert.ok(
    page.includes('href="/attorney/professional?section=practice-areas"'),
  );
});
