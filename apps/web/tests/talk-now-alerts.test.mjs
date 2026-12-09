// DEV-001 pass 5: Talk Now in a background tab (the owner's decision of
// 2026-11-29: an attorney stays available while the workspace tab is hidden,
// provided connectivity, presence detection and alerts stay reliable, and
// never indefinitely after the connection is lost).
//
// The pure helpers of src/presentation/talk-now-alerts.ts (title compose and
// restore, the new-entry diff, the notification text), and static checks of
// the presence, the heartbeat and the alerts module: the permission is asked
// only by the explicit button, every desktop notification is guarded by an
// already granted permission, its text carries only the modality, the
// duration and the deadline, and nothing is stored in the browser.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import {
  OFF_TITLE_PREFIX,
  REQUEST_TITLE_PREFIX,
  alertTitle,
  baseTitleOf,
  newInstantEntries,
  notificationBody,
  respondByText,
} from "../src/presentation/talk-now-alerts.ts";

const appRoot = new URL("../", import.meta.url);
const read = (path) => readFileSync(new URL(path, appRoot), "utf8");
const codeOf = (source) =>
  source.replace(/^\s*\/\/.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, "");

const entry = (id, path = "instant") =>
  Object.freeze({
    id,
    path,
    modality: "video",
    durationMinutes: 15,
    slotStart: null,
    decideBy: "2026-11-29T14:05:00Z",
    createdAt: "2026-11-29T14:00:00Z",
  });

test("TNA-1. the alert title is composed over the page's own title and restored to it exactly", () => {
  assert.equal(REQUEST_TITLE_PREFIX, "● Talk Now request — ");
  assert.equal(OFF_TITLE_PREFIX, "Talk Now is off — ");
  assert.equal(
    alertTitle("request", "Requests"),
    "● Talk Now request — Requests",
  );
  assert.equal(alertTitle("off", "Schedule"), "Talk Now is off — Schedule");
  // Alerting twice never stacks prefixes, and either alert replaces the other.
  assert.equal(
    alertTitle("request", alertTitle("request", "Requests")),
    "● Talk Now request — Requests",
  );
  assert.equal(
    alertTitle("off", alertTitle("request", "Requests")),
    "Talk Now is off — Requests",
  );
  for (const title of ["Requests", "", "Talk Now", "A — B"]) {
    assert.equal(baseTitleOf(title), title);
    assert.equal(baseTitleOf(alertTitle("request", title)), title);
    assert.equal(baseTitleOf(alertTitle("off", title)), title);
  }
});

test("TNA-2. only Talk Now Requests this tab has not seen yet raise an alert", () => {
  const a = entry("a");
  const b = entry("b");
  const scheduled = entry("s", "scheduled");
  assert.deepEqual(newInstantEntries([a, b, scheduled], []), [a, b]);
  assert.deepEqual(newInstantEntries([a, b, scheduled], ["a"]), [b]);
  assert.deepEqual(newInstantEntries([a, b], ["a", "b"]), []);
  assert.deepEqual(newInstantEntries([], ["a"]), []);
});

test("TNA-3. the notification text is the modality, the duration and the response deadline, nothing else", () => {
  assert.equal(
    notificationBody("video", 15, "2:05 PM UTC"),
    "Video · 15 minutes — respond by 2:05 PM UTC",
  );
  assert.equal(
    notificationBody("phone_call", 1, null),
    "Phone call · 1 minute",
  );
  assert.equal(respondByText(null), null);
  assert.equal(respondByText("not a time"), null);
  assert.match(
    respondByText("2026-11-29T14:05:00Z"),
    /^\d{1,2}:05\s[AP]M\s\S+$/u,
  );
  // The module's only notification is built from those three values.
  const code = codeOf(read("src/presentation/talk-now-alerts.ts"));
  const body = code.match(
    /new Notification\("Talk Now request", \{([\s\S]*?)\}\);/,
  );
  assert.ok(body, "one fixed-title notification");
  assert.equal(code.match(/new Notification\(/g).length, 1);
  assert.match(
    body[1],
    /^\s*body: notificationBody\(\s*entry\.modality,\s*entry\.durationMinutes,\s*respondByText\(entry\.decideBy, timeZone\),\s*\),\s*tag: entry\.id,\s*$/,
  );
  // DEV-001 release 6 staging fixes (F6): in the attorney's preferred zone
  // when one is given (with its own abbreviation), across a DST change.
  assert.equal(
    respondByText("2027-03-14T08:30:00Z", "America/Denver"),
    "1:30 AM MST",
  );
  assert.equal(
    respondByText("2027-03-14T09:30:00Z", "America/Denver"),
    "3:30 AM MDT",
  );
  assert.equal(
    respondByText("2027-03-14T09:30:00Z", "America/Phoenix"),
    "2:30 AM MST",
  );
});

test("TNA-4. a desktop notification is shown only with an already granted permission while the tab is hidden; the permission is asked only by the explicit button", () => {
  const alerts = codeOf(read("src/presentation/talk-now-alerts.ts"));
  const presence = codeOf(read("app/attorney/presence.tsx"));
  const heartbeat = codeOf(read("app/attorney/schedule/heartbeat.tsx"));
  const page = codeOf(read("app/attorney/schedule/page.tsx"));
  // The notification function returns before `new Notification` unless the
  // permission is already granted and the tab is hidden.
  const notify = alerts.slice(
    alerts.indexOf("function desktopNotification("),
    alerts.indexOf("export function alertTalkNow("),
  );
  const guard = notify.indexOf(
    '!("Notification" in window && Notification.permission === "granted") ||\n    !hidden()',
  );
  assert.ok(guard > 0, "the granted-permission guard");
  assert.ok(guard < notify.indexOf("new Notification("));
  assert.match(notify, /notice\.onclick = \(\) => \{\s*window\.focus\(\);/);
  assert.match(notify, /navigate\(`\/attorney\/requests\/\$\{entry\.id\}`\);/);
  // requestPermission appears once, inside the button's click handler.
  assert.equal(alerts.match(/requestPermission\(/g).length, 1);
  const button = alerts.slice(
    alerts.indexOf("export function TalkNowDesktopAlerts("),
  );
  assert.ok(button.includes("Notification.requestPermission()"));
  assert.match(button, /onClick: allow/);
  assert.match(button, /if \(permission !== "default"\) \{\s*return null;/);
  assert.ok(button.includes('"Allow desktop alerts"'));
  for (const source of [presence, heartbeat, page]) {
    assert.doesNotMatch(source, /requestPermission|new Notification/);
  }
  // The button is rendered in the Talk Now card (DEV-001 release 4, pass
  // 14b re-pin: the card on the Availability & pricing page, the status line
  // in the sidebar's Talk Now card).
  const card = page.slice(
    page.indexOf("function TalkNowCard("),
    page.indexOf("function ClientTimes("),
  );
  assert.match(card, /<\/p>\s*<TalkNowDesktopAlerts \/>\s*<\/section>/);
  assert.equal(page.match(/<TalkNowDesktopAlerts \/>/g).length, 1);
  assert.ok(
    codeOf(read("src/presentation/attorney-workspace.tsx")).includes(
      '<span className="aw-talk-status" id="aw-talk-status"></span>',
    ),
  );
  assert.ok(presence.includes('const CHECK_SLOT = "aw-talk-status";'));
  // The chime starts only from a context primed by a gesture: a pointer
  // press in the workspace (once), the Talk Now switch, the alerts button.
  assert.match(
    alerts,
    /if \(context === null \|\| context\.state !== "running"\) \{\s*return;/,
  );
  assert.match(
    presence,
    /document\.addEventListener\("pointerdown", prime, \{ once: true \}\);/,
  );
  assert.match(presence, /primeChime\(\);\s*onToggle\(\);/);
  assert.doesNotMatch(alerts, /new Audio\(|\.mp3|\.wav|\.ogg|<audio/);
});

test("TNA-5. nothing is stored in the browser and nothing about the client is shown", () => {
  for (const file of [
    "src/presentation/talk-now-alerts.ts",
    "app/attorney/presence.tsx",
    "app/attorney/schedule/heartbeat.tsx",
  ]) {
    const code = codeOf(read(file));
    assert.doesNotMatch(
      code,
      /localStorage|sessionStorage|indexedDB|document\.cookie|caches\./,
      file,
    );
    assert.doesNotMatch(code, /client(?:Name|_name|Email)|intake/i, file);
  }
  const alerts = codeOf(read("src/presentation/talk-now-alerts.ts"));
  assert.doesNotMatch(alerts, /fetch\(|XMLHttpRequest|sendBeacon/);
});

test("TNA-6. the presence keeps polling while hidden, alerts only new Talk Now Requests and restores the title when visible, decided or gone", () => {
  const presence = codeOf(read("app/attorney/presence.tsx"));
  assert.doesNotMatch(presence, /document\.visibilityState !== "visible"/);
  assert.match(presence, /const POLL_MS = 10000;/);
  assert.match(
    presence,
    /const fresh = newInstantEntries\(incoming\.entries, seen\);/,
  );
  assert.match(
    presence,
    /alertTalkNow\(\s*first,\s*\(path\) => router\.push\(path\),\s*viewerZone,?\s*\);/,
  );
  assert.equal(presence.match(/alertTalkNow\(/g).length, 1);
  // Restored when visible, on a decision, on dismissal, when the Request
  // leaves the queue, and when the presence unmounts.
  assert.ok(presence.match(/restoreTitle\(\);/g).length >= 5);
  assert.match(
    presence,
    /if \(document\.visibilityState === "visible"\) \{\s*restoreTitle\(\);/,
  );
  assert.match(presence, /onWatch=\{\(id\) => \{\s*restoreTitle\(\);/);
  assert.match(presence, /onDone=\{\(id\) => \{\s*restoreTitle\(\);/);
  // A lapse is announced only when a server check failed in between or the
  // server's own deadline has passed, never after the attorney's toggle.
  assert.match(presence, /if \(previous\.missed \|\| expired\) \{/);
  assert.match(presence, /previous\.on && toggling\.current === "no"/);
  // DEV-001 release 6 staging fixes (F6): in the attorney's preferred zone.
  assert.match(
    presence,
    /describeHeartbeat\(\s*heartbeat,\s*lapsed,\s*viewerZone,?\s*\)/,
  );
});

test("TNA-7. the server check line says when Rosuno cannot reach this browser and when Talk Now turned off on its own", () => {
  const heartbeat = codeOf(read("app/attorney/schedule/heartbeat.tsx"));
  // DEV-001 release 6 (pass 17a): describeHeartbeat is the module's last
  // function (the beat itself is asked by the presence's one call per tick).
  const describe = heartbeat.slice(
    heartbeat.indexOf("export function describeHeartbeat("),
  );
  assert.match(describe, /\n {2}lapsed = false,\n/);
  // DEV-001 release 4 (pass 14b) re-pin (UX plan 3.5, 3.7): the same cases
  // in plain words, without "Server check:" or "Instant mode"; plainly off
  // shows no line (the switch says so); on shows the server's own deadline
  // in the viewer's time.
  assert.match(
    describe,
    /if \(state\.instant === null \|\| !state\.instant\.on\) \{\s*return lapsed\s*\? \{\s*text: "Talk Now turned off because Rosuno couldn’t reach this browser\. Turn it on again\.",\s*signIn: false,\s*\}\s*: null;/,
  );
  // DEV-001 release 6 staging fixes re-pin (P4 4.9): the lease line follows
  // the server's derived state (why Talk Now is paused, else its label).
  assert.match(
    describe,
    /const lease = `On until \$\{zonedText\(\s*state\.instant\.expiresAt \?\? "",\s*"time",\s*timeZone,\s*\)\} · renews while a signed-in Rosuno workspace stays connected\.`;/,
  );
  assert.match(
    describe,
    /text: status === null \? lease : `\$\{status\}\. \$\{lease\}`,/,
  );
  assert.match(
    describe,
    /default:\s*return \{\s*text: "Rosuno can’t reach this browser right now\. Talk Now turns off automatically if this continues\.",\s*signIn: false,\s*\};/,
  );
  assert.doesNotMatch(heartbeat, /Server check|Instant mode|formatUtc/);
  // A failed request reads as unavailable (DEV-001 release 6, pass 17a
  // re-pin: the presence's one call per tick, when the beat was asked).
  assert.match(
    codeOf(read("app/attorney/presence.tsx")),
    /\.catch\(\(\) => \{\s*if \(ask\.heartbeat\) \{\s*setHeartbeat\(Object\.freeze\(\{ status: "unavailable" \}\)\);/,
  );
  const page = read("app/attorney/schedule/page.tsx").replace(/\s+/g, " ");
  assert.ok(
    page.includes(
      // DEV-001 release 6 staging fixes re-pin (the owner's decision of
      // 2026-12-07): Talk Now is one attorney-level state.
      "Talk Now is one setting for your account: every signed-in session shows it, and turning it off in any of them turns it off everywhere. It stays on while a Rosuno workspace tab is open and connected, even in the background, and turns off shortly after Rosuno stops hearing from all of them. Signing out turns off what that session turned on.",
    ),
  );
});

test("DEV-001: a Talk Now alert never stays on the screen after its Request is decided or the consultation is open", () => {
  const presence = codeOf(read("app/attorney/presence.tsx"));
  const alerts = codeOf(read("src/presentation/talk-now-alerts.ts"));
  // The desktop alert is tracked, closed with the workspace alert and at the
  // Request's deadline at the latest.
  assert.match(
    alerts,
    /notices = \[\.\.\.notices, \{ id: entry\.id, notice \}\]/,
  );
  assert.match(alerts, /export function closeTalkNowNotices\(\)/);
  assert.match(alerts, /closeNotice\(entry\.id\)/);
  // Every place the workspace restores the title also closes the alerts.
  const restores = presence.match(/restoreTitle\(\);/g) ?? [];
  const closes = presence.match(/closeTalkNowNotices\(\);/g) ?? [];
  assert.equal(closes.length, restores.length);
  assert.ok(restores.length >= 3);
  // The in-page alert leaves when the attorney is in the consultation.
  assert.match(
    presence,
    /pathname\.startsWith\(\s*`\/attorney\/consultations\/\$\{view\.watched\.consultationId\}`/,
  );
  assert.match(presence, /if \(inRoom\) \{\s*onDone\(entry\.id\);/);
});
