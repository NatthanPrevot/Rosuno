// DEV-001 release 6 staging fixes (owner direction 2026-12-07: show the
// attorney's scheduling time zone to clients; the scheduling zone only, no
// private location). The dual-zone line before a Request exists: the public
// reads' scheduling_timezone_name, shown beside the client's own time on the
// booking panel (each open time, the next opening, the chosen time), the
// directory card and profile's next opening, and the Review & send; the
// Request and Consultation pages keep their own line. Zones are "different"
// when their UTC offsets differ at that instant. Display only.

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { pathToFileURL } from "node:url";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";

const appRoot = new URL("../", import.meta.url);
const read = (path) => readFileSync(new URL(path, appRoot), "utf8");
const codeOf = (source) =>
  source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
const flat = (source) => codeOf(source).replace(/\s+/g, " ");

const directory = mkdtempSync(join(tmpdir(), "rosuno-dev-001-sz-"));
after(() => rmSync(directory, { recursive: true, force: true }));

// A module transpiled with its imports relinked to exactly the given targets.
function transpiled(source, name, targets) {
  const output = ts.transpileModule(read(source), {
    fileName: `${name}.tsx`,
    reportDiagnostics: true,
    compilerOptions: {
      jsx: ts.JsxEmit.ReactJSX,
      module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.ES2022,
      verbatimModuleSyntax: true,
    },
  });
  assert.equal(output.diagnostics?.length ?? 0, 0, source);
  const seen = new Set();
  const code = output.outputText.replace(
    /(\bfrom\s+|\bimport\s+)"([^"]+)"/g,
    (_m, keyword, specifier) => {
      assert.ok(Object.hasOwn(targets, specifier), `${source}: ${specifier}`);
      seen.add(specifier);
      return `${keyword}"${targets[specifier]}"`;
    },
  );
  assert.deepEqual([...seen].sort(), Object.keys(targets).sort(), source);
  const file = join(directory, `${name}.mjs`);
  writeFileSync(file, code);
  return pathToFileURL(file).href;
}

const react = import.meta.resolve("react");
const jsxRuntime = import.meta.resolve("react/jsx-runtime");
const localTimeUrl = transpiled("src/presentation/local-time.tsx", "local", {
  react,
  "react/jsx-runtime": jsxRuntime,
});
const { zonedText } = await import(localTimeUrl);
const { counterpartPartText, dualZoneText, DualZoneTime, CounterpartTime } =
  await import(
    transpiled("src/presentation/dual-zone.tsx", "dual", {
      react,
      "react/jsx-runtime": jsxRuntime,
      "./local-time.tsx": localTimeUrl,
    })
  );

const line = (at, style, viewer, attorney) =>
  dualZoneText(at, style, viewer, attorney, "Maya", "with-other");

test("SZ-1. the same zone (or the same UTC offset at that instant) shows the client's time alone, exactly as before", () => {
  const at = "2026-12-04T17:30:00Z";
  for (const style of ["slot", "slot-plain"]) {
    const alone = zonedText(at, style, "America/New_York");
    assert.equal(
      line(at, style, "America/New_York", "America/New_York"),
      alone,
    );
    // Another zone name with the same offset at that instant.
    assert.equal(line(at, style, "America/New_York", "America/Toronto"), alone);
    assert.ok(!alone.includes("(your time)"));
  }
  // The offset decides, not the name or its abbreviation: London and UTC are
  // the same clock in December (GMT and UTC), an hour apart in July.
  assert.equal(counterpartPartText(at, "Europe/London", "UTC", "Maya"), null);
  assert.equal(
    counterpartPartText("2027-07-02T17:30:00Z", "Europe/London", "UTC", "Maya"),
    "5:30 PM for Maya",
  );
  // Kolkata and Colombo: both UTC+05:30.
  assert.equal(
    counterpartPartText(at, "Asia/Kolkata", "Asia/Colombo", "Maya"),
    null,
  );
});

test("SZ-2. a different zone: '{client time} (your time) · {attorney time} for {first}', with the attorney's weekday when their date differs", () => {
  const at = "2026-12-04T17:30:00Z";
  assert.equal(
    line(at, "slot", "America/New_York", "America/Los_Angeles"),
    `${zonedText(at, "slot", "America/New_York")} (your time) · 9:30 AM for Maya`,
  );
  assert.equal(
    line(at, "slot-plain", "America/New_York", "America/Los_Angeles"),
    `${zonedText(at, "slot-plain", "America/New_York")} (your time) · 9:30 AM for Maya`,
  );
  assert.equal(
    line("2026-12-04T00:15:00Z", "slot", "America/Los_Angeles", "Asia/Tokyo"),
    `${zonedText("2026-12-04T00:15:00Z", "slot", "America/Los_Angeles")} (your time) · Fri 9:15 AM for Maya`,
  );
});

test("SZ-3. a DST boundary: Phoenix and Los Angeles share an offset until the 2026-11-01 change and differ after it; Denver and Phoenix the other way round on 2027-03-14", () => {
  // 2026-11-01 08:30Z: 01:30 PDT (UTC-7) and 01:30 MST (UTC-7).
  const before = "2026-11-01T08:30:00Z";
  assert.equal(
    line(before, "slot", "America/Phoenix", "America/Los_Angeles"),
    zonedText(before, "slot", "America/Phoenix"),
  );
  // 2026-11-01 09:30Z: the repeated 01:30, now PST (UTC-8), and 02:30 MST.
  const afterChange = "2026-11-01T09:30:00Z";
  assert.equal(
    line(afterChange, "slot", "America/Phoenix", "America/Los_Angeles"),
    `${zonedText(afterChange, "slot", "America/Phoenix")} (your time) · 1:30 AM for Maya`,
  );
  // 2027-03-14: Denver moves to UTC-6, Phoenix stays at UTC-7.
  assert.equal(
    line("2027-03-14T08:30:00Z", "slot", "America/Denver", "America/Phoenix"),
    zonedText("2027-03-14T08:30:00Z", "slot", "America/Denver"),
  );
  assert.equal(
    counterpartPartText(
      "2027-03-14T09:30:00Z",
      "America/Denver",
      "America/Phoenix",
      "Maya",
    ),
    "2:30 AM for Maya",
  );
});

test("SZ-4. no attorney zone (unset, or not usable) shows the client's time alone; the Request and Consultation pages' own line ('always') is unchanged", () => {
  const at = "2026-12-04T17:30:00Z";
  for (const zone of [null, "Not/AZone"]) {
    assert.equal(
      line(at, "slot", "America/New_York", zone),
      zonedText(at, "slot", "America/New_York"),
    );
  }
  assert.equal(
    dualZoneText(at, "slot", "America/New_York", null, "Maya"),
    `${zonedText(at, "slot", "America/New_York")} (your time)`,
  );
  assert.equal(
    dualZoneText(at, "slot", "America/New_York", "America/Los_Angeles", "Maya"),
    `${zonedText(at, "slot", "America/New_York")} (your time) · 9:30 AM for Maya`,
  );
});

test("SZ-5. the server and the first render show the UTC text alone; the card's item shows nothing until the browser formats it", () => {
  const at = "2026-12-04T17:30:00Z";
  assert.equal(
    renderToStaticMarkup(
      createElement(DualZoneTime, {
        at,
        otherZone: "America/Los_Angeles",
        otherName: "Maya",
        style: "slot",
        ownLabel: "with-other",
      }),
    ),
    `<time dateTime="${at}">Fri, Dec 4 · 5:30 PM UTC</time>`,
  );
  assert.equal(
    renderToStaticMarkup(
      createElement(CounterpartTime, {
        at,
        otherZone: "America/Los_Angeles",
        otherName: "Maya",
        item: { className: "i", prefix: "Next opening · " },
      }),
    ),
    "",
  );
});

test("SZ-6. each surface reuses the dual-zone line with the public reads' scheduling zone; the Request and Consultation pages already use it", () => {
  const panel = flat(read("src/presentation/booking-panel.tsx"));
  assert.ok(
    panel.includes("const otherZone = zoneReady ? attorneyZone : null;"),
  );
  assert.ok(
    panel.includes(
      'dualZoneText(slot, "slot-plain", zone, otherZone, name, "with-other")',
    ),
  );
  assert.ok(
    panel.includes(
      'dualZoneText(nextOpening, "slot", zone, otherZone, name, "with-other")',
    ),
  );
  assert.ok(
    panel.includes("counterpartPartText(start, zone, otherZone, name)"),
  );
  const screen = flat(
    read("app/(public)/attorneys/[attorney]/profile-screen.tsx"),
  );
  assert.ok(screen.includes("attorneyZone={profile.schedulingZone}"));
  assert.ok(screen.includes("schedulingZone: profile.schedulingZone,"));
  const profile = flat(read("src/presentation/attorney-profile.tsx"));
  assert.ok(
    profile.includes(
      '<DualZoneTime at={content.nextOpening} otherZone={content.schedulingZone ?? null} otherName={firstNameOf(name) ?? name} style="slot" ownLabel="with-other" />',
    ),
  );
  const card = flat(read("src/presentation/attorney-card.tsx"));
  assert.ok(
    card.includes(
      '<CounterpartTime at={next} otherZone={details?.schedulingZone ?? null} otherName={firstNameOf(entry.displayName) ?? entry.displayName} item={{ className: "i", prefix: "Next opening · " }} />',
    ),
  );
  const review = flat(read("app/client/requests/new/page.tsx"));
  assert.ok(review.includes("attorneyZone={profile.profile.schedulingZone}"));
  assert.ok(
    review.includes(
      "attorneyZone={ attorneyZone ?? profile?.profile.schedulingZone ?? null }",
    ),
  );
  assert.ok(
    review.includes("attorneyZone={view.profile.profile.schedulingZone}"),
  );
  assert.ok(!review.includes("attorneyZone={null}"));
  for (const page of [
    "app/client/requests/[request]/page.tsx",
    "app/client/consultations/[consultation]/page.tsx",
  ]) {
    const code = flat(read(page));
    assert.ok(code.includes("<DualZoneTime"), page);
    assert.ok(code.includes("otherZone={attorneyZone}"), page);
    assert.ok(code.includes("const attorneyZone ="), page);
  }
  // Only the scheduling zone's name is read from the public reads: one
  // column in each read's exact column list, read once by each reader.
  const discovery = codeOf(read("src/application/discovery.ts"));
  assert.equal(
    [...discovery.matchAll(/"scheduling_timezone_name"/g)].length,
    4,
  );
  assert.equal([...discovery.matchAll(/readSchedulingZone\(/g)].length, 3);
  assert.doesNotMatch(
    discovery,
    /"(?:city|region|country|address|postal_code|latitude|longitude)"/,
  );
});
