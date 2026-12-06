// DEV-001 pass 8: the client Talk Now bar's accepted variant (the owner's
// UI/UX design, Main.dc.html tnBar C-2; PASS3 N-C9) over the client's own
// accepted Talk Now consultation read (client_talk_now_consultation); the
// notification bell's unread count over the per-notification read marker
// (Main.dc.html cx-bell; PASS3 NOT-1). CSP holds throughout: no inline
// style, no inline script, no storage and no fetch.

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { pathToFileURL } from "node:url";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";

import {
  isShownNotificationIds,
  MARK_READ_COLUMNS,
  markAttorneyNotificationsRead,
  markClientNotificationsRead,
  resolveAttorneyUnreadCount,
  resolveClientUnreadCount,
  UNREAD_COLUMNS,
} from "../src/application/notification-center.ts";
import {
  CLIENT_TALK_NOW_CONSULTATION_COLUMNS,
  resolveClientTalkNowConsultation,
} from "../src/application/participant-workspaces.ts";
import {
  createCenterReads,
  createCenterWrites,
} from "../src/infrastructure/communications/communication-adapter.ts";
import { writeAppLink } from "./app-link-fixture.mjs";

const appRoot = new URL("../", import.meta.url);
const read = (path) => readFileSync(new URL(path, appRoot), "utf8");
const codeOf = (source) =>
  source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

const ID = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const SUBJECT = "6f1c2d3e-4a5b-4c6d-8e7f-901234567890";
const USER = "11111111-1111-4111-8111-111111111111";
const CLIENT = "22222222-2222-4222-8222-222222222222";
const rows = (list) => ({ kind: "rows", rows: list });
const UNREADABLE = { kind: "unreadable" };

// ---------------------------------------------------------------------------
// The bar (a client component, transpiled with stand-ins for its imports)
// ---------------------------------------------------------------------------

const directory = mkdtempSync(join(tmpdir(), "rosuno-dev-001-pass8-"));
after(() => rmSync(directory, { recursive: true, force: true }));
const STANDINS = {
  // DEV-001 release 6 (pass 17a): and the router the bell asks to draw the
  // page afresh once the notification center is left (never while
  // rendering).
  "next/navigation":
    "export function usePathname() { return globalThis.__pass8Path ?? null; } export function useRouter() { return { refresh() {} }; }",
  "./countdown.tsx":
    "export function Countdown({ until, fallback }) { return `[${until}|${fallback}]`; }",
  "./live-refresh.tsx":
    "export function LiveRefresh({ seconds }) { return `[refresh ${seconds}]`; }",
};

async function loadModule(path, name) {
  const output = ts.transpileModule(read(path), {
    fileName: `${name}.tsx`,
    reportDiagnostics: true,
    compilerOptions: {
      jsx: ts.JsxEmit.ReactJSX,
      module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.ES2022,
      verbatimModuleSyntax: true,
    },
  });
  assert.deepEqual(output.diagnostics, []);
  const code = output.outputText.replace(
    /(\bfrom\s+|\bimport\s+)"([^"]+)"/g,
    (_m, keyword, specifier) => {
      if (specifier === "react/jsx-runtime" || specifier === "react") {
        return `${keyword}"${import.meta.resolve(specifier)}"`;
      }
      if (Object.hasOwn(STANDINS, specifier)) {
        const file = `${specifier.replace(/[^a-z]/g, "_")}.mjs`;
        writeFileSync(join(directory, file), STANDINS[specifier]);
        return `${keyword}"${pathToFileURL(join(directory, file)).href}"`;
      }
      // DEV-001 release 6 (pass 17a): the bar's and the bell's links are the
      // first-party link, linked as written.
      if (specifier === "./app-link.tsx") {
        return `${keyword}"${writeAppLink(directory)}"`;
      }
      throw new Error(`unexpected import ${specifier}`);
    },
  );
  const out = join(directory, `${name}.mjs`);
  writeFileSync(out, code);
  return import(pathToFileURL(out).href);
}

const CONSULTATION_HREF = `/client/consultations/${ID(2)}`;

test("P8-1. after acceptance the Talk Now bar says '{first} accepted' with 'Go to your consultation' (the client's own consultation page) on every client page but the request and consultation pages, without a countdown or refresh; a waiting request takes precedence; with neither it shows nothing", async () => {
  const bar = await loadModule(
    "src/presentation/client-talk-now-bar.tsx",
    "client-talk-now-bar",
  );
  const accepted = { attorneyFirstName: "Maya", href: CONSULTATION_HREF };
  const waiting = {
    attorneyFirstName: "Maya",
    responseDeadline: "2026-11-29T10:05:00.000Z",
    href: `/client/requests/${ID(1)}`,
  };
  const render = (path, props) => {
    globalThis.__pass8Path = path;
    return renderToStaticMarkup(
      createElement(bar.ClientTalkNowBar, { serverNow: 1, ...props }),
    );
  };
  try {
    assert.equal(
      render("/client", { request: null, accepted }),
      `<div class="l-possticky-t0-z39-bgpage-bb1-solid-line" data-tn-bar="1" role="status"><div class="wrap row l-g12-pt10-pb10-fwrwrap"><span class="sm l-fw600">Maya accepted</span><a class="btn btn-ink btn-sm l-mlauto" href="${CONSULTATION_HREF}">Go to your consultation</a></div></div>`,
    );
    assert.ok(
      render("/client/payments", {
        request: null,
        accepted: { ...accepted, attorneyFirstName: null },
      }).includes(">Your attorney accepted<"),
    );
    // The waiting request takes precedence (its countdown and refresh).
    const both = render("/client", { request: waiting, accepted });
    assert.ok(both.includes("Talk Now request to Maya · "));
    assert.ok(both.includes("[refresh 15]"));
    assert.ok(!both.includes("accepted"));
    for (const path of [
      `/client/requests/${ID(1)}`,
      `/client/consultations/${ID(2)}`,
      null,
    ]) {
      assert.equal(render(path, { request: null, accepted }), "", path);
    }
    assert.equal(render("/client", { request: null, accepted: null }), "");
    assert.equal(render("/client", { request: null }), "");
  } finally {
    delete globalThis.__pass8Path;
  }
  const code = codeOf(read("src/presentation/client-talk-now-bar.tsx"));
  assert.doesNotMatch(
    code,
    /\bstyle=|dangerouslySetInnerHTML|fetch\(|localStorage|sessionStorage|setInterval|setTimeout/,
  );
});

test("P8-2. the client layout reads the accepted consultation only when no request is waiting, through its own client read with the client's participant workspace sources, and hands the bar only the attorney's first name and the client's own consultation page; it reads no request value of its own", () => {
  const layout = codeOf(read("app/client/layout.tsx")).replace(/\s+/g, " ");
  for (const fragment of [
    "const view = await resolveClientTalkNowConsultation(CLIENT_WORKSPACE_SOURCES);",
    'if (view.status !== "ready" || view.consultation === null) { return null; }',
    "attorneyFirstName: firstNameOf(view.consultation.attorneyName),",
    "href: clientConsultationPathFor(view.consultation.consultationId),",
    "const accepted = talkNow === null ? await acceptedTalkNowConsultation() : null;",
    "<ClientTalkNowBar request={talkNow} accepted={accepted} serverNow={Date.now()} />",
  ]) {
    assert.ok(layout.includes(fragment), fragment);
  }
  assert.equal(layout.match(/resolveClientTalkNowConsultation\(/g).length, 1);
  assert.doesNotMatch(
    layout,
    /headers\(|cookies\(|\bparams\b|searchParams|\.rpc\(|\.from\(|process\.env/,
  );
});

// ---------------------------------------------------------------------------
// The use case
// ---------------------------------------------------------------------------

function clientWorld(answer, { client = true, subject = SUBJECT } = {}) {
  const calls = [];
  const clientIntake = {
    session: { currentSubject: async () => subject },
    contexts: { contextsOf: async () => ["client"] },
    account: {
      currentAccount: async () => ({
        kind: "user",
        id: subject,
        emailConfirmedAt: "2026-11-01T00:00:00Z",
      }),
    },
    reads: async () => ({
      usersOf: async (a) =>
        rows(
          a === SUBJECT && client
            ? [{ id: USER, auth_user_id: SUBJECT, account_state: "active" }]
            : [],
        ),
      clientProfilesOf: async (u) =>
        rows(u === USER ? [{ id: CLIENT, user_id: USER }] : []),
    }),
    writes: async () => ({}),
  };
  const reads = {
    talkNowConsultation: async (...args) => {
      calls.push(["talkNowConsultation", ...args]);
      return answer;
    },
  };
  return { calls, sources: { clientIntake, reads: async () => reads } };
}

const consultationRow = (overrides = {}) => ({
  request_id: ID(1),
  consultation_id: ID(2),
  attorney_display_name: "Maya Ellison",
  ...overrides,
});

test("P8-3. the accepted Talk Now consultation is read strictly for the verified client: exactly its three columns, none is none, one row is the consultation, a malformed, extra or second row or an unreadable answer is unavailable, and a visitor or a non-client is refused before anything is read", async () => {
  assert.deepEqual(Object.keys(consultationRow()), [
    ...CLIENT_TALK_NOW_CONSULTATION_COLUMNS,
  ]);
  let w = clientWorld(rows([consultationRow()]));
  assert.deepEqual(await resolveClientTalkNowConsultation(w.sources), {
    status: "ready",
    consultation: {
      requestId: ID(1),
      consultationId: ID(2),
      attorneyName: "Maya Ellison",
    },
  });
  assert.deepEqual(w.calls, [["talkNowConsultation"]]);
  w = clientWorld(rows([consultationRow({ attorney_display_name: null })]));
  assert.equal(
    (await resolveClientTalkNowConsultation(w.sources)).consultation
      .attorneyName,
    null,
  );
  w = clientWorld(rows([]));
  assert.deepEqual(await resolveClientTalkNowConsultation(w.sources), {
    status: "ready",
    consultation: null,
  });
  for (const answer of [
    UNREADABLE,
    rows([consultationRow(), consultationRow({ request_id: ID(3) })]),
    rows([consultationRow({ consultation_id: "not-a-uuid" })]),
    rows([consultationRow({ request_id: null })]),
    rows([consultationRow({ attorney_display_name: "" })]),
    rows([consultationRow({ attorney_display_name: 7 })]),
    rows([{ ...consultationRow(), extra: true }]),
    rows([{ request_id: ID(1), consultation_id: ID(2) }]),
  ]) {
    w = clientWorld(answer);
    assert.equal(
      (await resolveClientTalkNowConsultation(w.sources)).status,
      "unavailable",
      JSON.stringify(answer),
    );
  }
  w = clientWorld(rows([consultationRow()]), { subject: null });
  assert.equal(
    (await resolveClientTalkNowConsultation(w.sources)).status,
    "sign-in-required",
  );
  assert.deepEqual(w.calls, []);
  w = clientWorld(rows([consultationRow()]), { client: false });
  assert.notEqual(
    (await resolveClientTalkNowConsultation(w.sources)).status,
    "ready",
  );
  assert.deepEqual(w.calls, []);
});

// ---------------------------------------------------------------------------
// The notification bell and the read marker
// ---------------------------------------------------------------------------

test("P8-4. the bell links the area's notification center with the design's badge of the unread count ('9+' above nine) and a label saying how many; none when nothing is unread or on the center itself", async () => {
  const module = await loadModule(
    "src/presentation/notification-bell.tsx",
    "notification-bell",
  );
  const render = (path, props) => {
    globalThis.__pass8Path = path;
    return renderToStaticMarkup(createElement(module.NotificationBell, props));
  };
  const svg =
    '<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9.5a6 6 0 0 1 12 0c0 4.6 1.6 6.3 2.4 7H3.6C4.4 15.8 6 14.1 6 9.5z"></path><path d="M10 20a2.2 2.2 0 0 0 4 0"></path></svg>';
  try {
    assert.equal(
      render("/client", { href: "/client/notifications", unread: 3 }),
      `<a class="cx-bell rz-acct__bell" href="/client/notifications" aria-label="Notifications, 3 unread">${svg}<span class="cx-bdg" aria-hidden="true">3</span></a>`,
    );
    assert.ok(
      render("/attorney/requests", {
        href: "/attorney/notifications",
        unread: 12,
      }).includes('aria-label="Notifications, 12 unread"'),
    );
    assert.ok(
      render("/attorney/requests", {
        href: "/attorney/notifications",
        unread: 12,
      }).includes('<span class="cx-bdg" aria-hidden="true">9+</span>'),
    );
    for (const [path, props] of [
      ["/client", { href: "/client/notifications", unread: 0 }],
      ["/client/notifications", { href: "/client/notifications", unread: 4 }],
      [
        "/attorney/notifications",
        { href: "/attorney/notifications", unread: 1 },
      ],
    ]) {
      assert.equal(
        render(path, props),
        `<a class="cx-bell rz-acct__bell" href="${props.href}" aria-label="Notifications">${svg}</a>`,
        path,
      );
    }
  } finally {
    delete globalThis.__pass8Path;
  }
  assert.deepEqual(
    [0, 1, 9, 10, 100].map((n) => module.badgeText(n)),
    [null, "1", "9", "9+", "9+"],
  );
  const code = codeOf(read("src/presentation/notification-bell.tsx"));
  assert.doesNotMatch(
    code,
    /\bstyle=|dangerouslySetInnerHTML|fetch\(|localStorage|sessionStorage|setInterval|setTimeout/,
  );
});

const centerWorld = (answers, { client = true, subject = SUBJECT } = {}) => {
  const base = clientWorld(null, { client, subject });
  const calls = [];
  const reads = {
    center: async () => rows([]),
    unreadCount: async () => {
      calls.push(["unreadCount"]);
      return answers.unread ?? rows([]);
    },
  };
  const writes = {
    acknowledge: async () => ({ kind: "unreadable" }),
    markRead: async (ids) => {
      calls.push(["markRead", ids]);
      return answers.mark ?? rows([]);
    },
  };
  return {
    calls,
    sources: {
      clientIntake: base.sources.clientIntake,
      reads: async () => reads,
      writes: async () => writes,
    },
  };
};

const attorneySources = (stage, answers) => {
  const calls = [];
  return {
    calls,
    sources: {
      session: { currentSubject: async () => SUBJECT },
      attorney: {
        contextsOf: async () => (stage === null ? [] : ["attorney"]),
        principalOf: async () =>
          stage === null
            ? { contexts: [], stage: null }
            : { contexts: ["attorney"], stage },
      },
      reads: async () => ({
        center: async () => rows([]),
        unreadCount: async () => {
          calls.push(["unreadCount"]);
          return answers.unread ?? rows([]);
        },
      }),
      writes: async () => ({
        acknowledge: async () => ({ kind: "unreadable" }),
        markRead: async (ids) => {
          calls.push(["markRead", ids]);
          return answers.mark ?? rows([]);
        },
      }),
    },
  };
};

test("P8-5. the unread count is read strictly through the center's own admission: one row of a whole count 0 to 100 is ready; no row, two rows, another column, a negative, fractional or larger count or an unreadable answer is unavailable; a visitor, a non-client and an attorney without an attorney profile are refused before anything is read", async () => {
  assert.deepEqual([...UNREAD_COLUMNS], ["unread_count"]);
  for (const n of [0, 7, 100]) {
    const w = centerWorld({ unread: rows([{ unread_count: n }]) });
    assert.deepEqual(await resolveClientUnreadCount(w.sources), {
      status: "ready",
      unread: n,
    });
    assert.deepEqual(w.calls, [["unreadCount"]]);
  }
  for (const answer of [
    rows([]),
    rows([{ unread_count: 1 }, { unread_count: 1 }]),
    rows([{ unread: 1 }]),
    rows([{ unread_count: 1, extra: 1 }]),
    rows([{ unread_count: -1 }]),
    rows([{ unread_count: 1.5 }]),
    rows([{ unread_count: 101 }]),
    rows([{ unread_count: "3" }]),
    UNREADABLE,
  ]) {
    const w = centerWorld({ unread: answer });
    assert.equal(
      (await resolveClientUnreadCount(w.sources)).status,
      "unavailable",
      JSON.stringify(answer),
    );
  }
  let w = centerWorld(
    { unread: rows([{ unread_count: 1 }]) },
    { subject: null },
  );
  assert.equal(
    (await resolveClientUnreadCount(w.sources)).status,
    "sign-in-required",
  );
  assert.deepEqual(w.calls, []);
  w = centerWorld({ unread: rows([{ unread_count: 1 }]) }, { client: false });
  assert.notEqual((await resolveClientUnreadCount(w.sources)).status, "ready");
  assert.deepEqual(w.calls, []);
  let a = attorneySources("approved", { unread: rows([{ unread_count: 2 }]) });
  assert.deepEqual(await resolveAttorneyUnreadCount(a.sources), {
    status: "ready",
    unread: 2,
  });
  a = attorneySources(null, { unread: rows([{ unread_count: 2 }]) });
  assert.notEqual(
    (await resolveAttorneyUnreadCount(a.sources)).status,
    "ready",
  );
  assert.deepEqual(a.calls, []);
});

test("P8-6. marking the shown ones read sends only 1 to 100 distinct Notification ids through the center's own admission and reads one row of a whole count no larger than the ids sent; anything else is invalid before anything is sent, and an unexpected answer is unavailable", async () => {
  assert.deepEqual([...MARK_READ_COLUMNS], ["marked"]);
  const ids = [ID(11), ID(12), ID(13)];
  let w = centerWorld({ mark: rows([{ marked: 2 }]) });
  assert.deepEqual(await markClientNotificationsRead(w.sources, ids), {
    status: "marked",
    marked: 2,
  });
  assert.deepEqual(w.calls, [["markRead", ids]]);
  const hundred = Array.from({ length: 100 }, (_, n) => ID(1000 + n));
  assert.equal(isShownNotificationIds(hundred), true);
  for (const value of [
    [],
    [...hundred, ID(2000)],
    [ID(1), ID(1)],
    [ID(1), "not-an-id"],
    "00000000-0000-4000-8000-000000000001",
    null,
    undefined,
    { 0: ID(1), length: 1 },
  ]) {
    assert.equal(isShownNotificationIds(value), false, JSON.stringify(value));
    w = centerWorld({ mark: rows([{ marked: 0 }]) });
    assert.deepEqual(await markClientNotificationsRead(w.sources, value), {
      status: "invalid",
    });
    assert.deepEqual(w.calls, []);
  }
  for (const answer of [
    rows([]),
    rows([{ marked: 4 }]),
    rows([{ marked: -1 }]),
    rows([{ marked: 1 }, { marked: 1 }]),
    rows([{ count: 1 }]),
    UNREADABLE,
  ]) {
    w = centerWorld({ mark: answer });
    assert.equal(
      (await markClientNotificationsRead(w.sources, ids)).status,
      "unavailable",
      JSON.stringify(answer),
    );
  }
  w = centerWorld({ mark: rows([{ marked: 1 }]) }, { subject: null });
  assert.equal(
    (await markClientNotificationsRead(w.sources, ids)).status,
    "sign-in-required",
  );
  assert.deepEqual(w.calls, []);
  let a = attorneySources("approved", { mark: rows([{ marked: 3 }]) });
  assert.deepEqual(await markAttorneyNotificationsRead(a.sources, ids), {
    status: "marked",
    marked: 3,
  });
  a = attorneySources(null, { mark: rows([{ marked: 3 }]) });
  assert.notEqual(
    (await markAttorneyNotificationsRead(a.sources, ids)).status,
    "marked",
  );
  assert.deepEqual(a.calls, []);
});

test("P8-7. the communication adapter calls the count and the mark by their literal names with exactly their arguments through the request's own client; malformed ids are refused before anything is sent", async () => {
  const log = [];
  const client = {
    rpc: async (name, args) => {
      log.push([name, args]);
      return { data: [], error: null };
    },
  };
  const reads = await createCenterReads(async () => client)();
  const writes = await createCenterWrites(async () => client)();
  await reads.unreadCount();
  const ids = [ID(21), ID(22)];
  await writes.markRead(ids);
  assert.deepEqual(log, [
    ["notification_unread_count", undefined],
    ["notification_mark_read", { p_notification_ids: ids }],
  ]);
  log.length = 0;
  for (const value of [[], [ID(1), ID(1)], ["x"], null]) {
    assert.deepEqual(await writes.markRead(value), UNREADABLE);
  }
  assert.deepEqual(
    await writes.markRead(Array.from({ length: 101 }, (_, n) => ID(n + 1))),
    UNREADABLE,
  );
  assert.deepEqual(log, []);
});

test("P8-8. the wiring: the client and attorney layouts draw the bell only from their notification center's own unread count; both centers render the mark of the ids they show; the client action hands them to the client use case and the attorney action goes through the step-up gate first; the forms send only the ids; the staff area has no bell (no staff notification center)", () => {
  const norm = (file) => codeOf(read(file)).replace(/\s+/g, " ");
  // DEV-001 release 6 (pass 18b) re-pin: each bell is its own async server
  // component in app/notification-bells.tsx (shared by the area layouts and
  // the public header), which makes the same one call of the center's own
  // unread count (and reads the newest the center shows, at once) and hands
  // that count to the popover; with no count there is no bell. The layouts
  // stream it in on its own (Suspense, no fallback) exactly as before and
  // read no count themselves.
  const bells = norm("app/notification-bells.tsx");
  assert.doesNotMatch(
    bells,
    /headers\(|cookies\(|\.rpc\(|process\.env|"use client"/,
  );
  // DEV-001 release 6 pass 18d re-pin: a third popover, the staff bell
  // (pinned below), beside the client and attorney bells.
  assert.equal(bells.match(/<NotificationPopover\b/g).length, 3);
  for (const [file, area] of [
    ["app/client/layout.tsx", "Client"],
    ["app/attorney/layout.tsx", "Attorney"],
  ]) {
    const code = norm(file);
    const lower = area.toLowerCase();
    assert.ok(
      bells.includes(
        `export async function ${area}Bell({ variant = "${area === "Client" ? "header" : "strip"}", }: { readonly variant?: "header" | "strip"; }) { const [unread, center] = await Promise.all([ resolve${area}UnreadCount(${area.toUpperCase()}_CENTER_SOURCES), resolve${area}Notifications(${area.toUpperCase()}_CENTER_SOURCES), ]); return unread.status === "ready" ? ( <NotificationPopover href="/${lower}/notifications" unread={unread.unread} entries={ center.status === "ready" ? popoverEntriesOf( center.entries, unread.unread, "/${lower}/notifications", ) : null } variant={variant} /> ) : null; }`,
      ),
      area,
    );
    assert.equal(
      bells.match(new RegExp(`resolve${area}UnreadCount\\(`, "g")).length,
      1,
      area,
    );
    assert.ok(
      code.includes(`import { ${area}Bell } from "../notification-bells.tsx";`),
      file,
    );
    // DEV-001 release 6 (pass 17b2) re-pin: the client layout hands its bell
    // to the shell's header (the reference's signed-in client header) in
    // place of the account strip; the attorney layout as before.
    assert.ok(
      code.includes(
        area === "Client"
          ? `bell={ <Suspense fallback={null}> <${area}Bell /> </Suspense> }`
          : `notifications={ <Suspense fallback={null}> <${area}Bell /> </Suspense> }`,
      ),
      file,
    );
    assert.doesNotMatch(code, /UnreadCount|NotificationBell\b/, file);
    assert.doesNotMatch(code, /headers\(|cookies\(|\.rpc\(|process\.env/, file);
  }
  // DEV-001 release 6 pass 18d re-pin: the staff layout now draws the staff
  // bell (the work waiting in the caller's scope, read from the staff home and
  // the queue counts; there are still no staff notification records, so
  // nothing reads an unread count or marks anything read) in the strip.
  const staffLayout = norm("app/staff/layout.tsx");
  assert.doesNotMatch(staffLayout, /NotificationBell|Unread/);
  assert.ok(
    staffLayout.includes(
      'notifications={ <Suspense fallback={null}> <StaffBell /> </Suspense> } notificationsHref="/staff/notifications"',
    ),
  );
  assert.ok(
    bells.includes(
      'export async function StaffBell() { const home = await resolveStaffHome(STAFF_CONFIGURATION_SOURCES); if (home.status !== "ready") { return null; } const counts = await resolveStaffQueueCounts(STAFF_DASHBOARD_SOURCES); if (counts === null) { return null; }',
    ),
  );
  assert.doesNotMatch(bells, /resolveStaffUnread|markStaff/);
  for (const area of ["client", "attorney"]) {
    const page = norm(`app/${area}/notifications/page.tsx`);
    assert.ok(
      page.includes(
        "<MarkShownRead notificationIds={view.entries.map((entry) => entry.id)} />",
      ),
      area,
    );
    const forms = norm(`app/${area}/notifications/forms.tsx`);
    assert.ok(
      forms.includes(
        'void markShownNotificationsReadAction(key.split(",")).catch(() => {});',
      ),
      area,
    );
  }
  const clientAction = norm("app/client/notifications/actions.ts");
  assert.ok(
    clientAction.includes(
      "await markClientNotificationsRead(CLIENT_CENTER_SOURCES, notificationIds);",
    ),
  );
  const attorneyAction = norm("app/attorney/notifications/actions.ts");
  assert.ok(
    attorneyAction.includes(
      "return gated(() => markAttorneyNotificationsRead(ATTORNEY_CENTER_SOURCES, notificationIds), );",
    ),
  );
  const strip = read("src/presentation/account-strip.tsx");
  // DEV-001 release 6 (pass 18b) re-pin: the bell, then the account avatar
  // menu (which lists the workspaces).
  assert.ok(strip.includes("          {notifications}\n          {menu}\n"));
});
