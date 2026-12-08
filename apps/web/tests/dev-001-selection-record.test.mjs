// DEV-001 pass 6 (PASS6-SPEC §2.2): the presentation record names the
// filters the client saw. A card's Talk now or Schedule travels as the
// selection's own request path (query key "path"); the availability filter
// and the page stay those of the list the attorney was chosen from, which the
// database re-derives (referral_create) and records as the client's
// narrowing. Before this fix the card's path was sent as the availability
// filter, which misrecorded the narrowing and refused selections from page 2
// onwards or from a profile. Every id is synthetic test data.
//
// DEV-001 release 6 (pass 17b2) re-pin: the public pages moved into the
// app/(public) route group (their addresses unchanged); every page path
// pinned here names its file there, exactly as before.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import {
  directoryPathFor,
  directoryPathOf,
  profileContextOf,
  profilePathFor,
  profileSelectionOf,
  selectionOf,
} from "../src/application/discovery.ts";
import { selectionPath } from "../src/application/sign-in-continuation.ts";

const appRoot = new URL("../", import.meta.url);
const read = (path) => readFileSync(new URL(path, appRoot), "utf8");
const codeOf = (source) =>
  source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const ATTORNEY = id(501);
const J_A = id(601);
const J_B = id(602);
const AREA = id(701);
const NONE = Object.freeze({
  modality: null,
  durationMinutes: null,
  maxPriceMinor: null,
});

test("SR-1. a profile carries the directory context it was opened from; a direct link carries none", () => {
  const context = {
    jurisdictionId: J_A,
    practiceAreaId: AREA,
    availability: "any",
    page: 3,
    refinements: NONE,
  };
  assert.equal(
    profilePathFor(ATTORNEY, context),
    `/attorneys/${ATTORNEY}?jurisdiction=${J_A}&practice_area=${AREA}&availability=any&page=3`,
  );
  assert.equal(
    directoryPathOf(context),
    `/find-an-attorney?jurisdiction=${J_A}&practice_area=${AREA}&availability=any&page=3`,
  );
  assert.deepEqual(
    profileContextOf(
      { practice_area: AREA, availability: "any", page: "3" },
      J_A,
    ),
    context,
  );
  assert.deepEqual(profileContextOf({ availability: "instant" }, J_A), {
    jurisdictionId: J_A,
    practiceAreaId: null,
    availability: "instant",
    page: 1,
    refinements: NONE,
  });
  // DEV-001 pass 6: the list's offer refinements travel with the context.
  const refined = profileContextOf(
    { availability: "any", page: "2", modality: "synthetic_video" },
    J_A,
  );
  assert.deepEqual(refined.refinements, {
    modality: "synthetic_video",
    durationMinutes: null,
    maxPriceMinor: null,
  });
  assert.equal(
    profilePathFor(ATTORNEY, refined),
    `/attorneys/${ATTORNEY}?jurisdiction=${J_A}&availability=any&page=2&modality=synthetic_video`,
  );
  // No context: a direct link (nothing but the jurisdiction), no
  // jurisdiction, or any malformed value. A malformed value never becomes a
  // broader context.
  for (const [values, jurisdiction] of [
    [{}, J_A],
    [{ availability: "any" }, null],
    [{ availability: "best" }, J_A],
    [{ page: "26" }, J_A],
    [{ page: "01" }, J_A],
    [{ practice_area: "not-a-uuid" }, J_A],
    [{ practice_area: [AREA, AREA] }, J_A],
    [{ availability: ["any", "any"] }, J_A],
    [{ modality: "Video" }, J_A],
    [{ max_price: "0" }, J_A],
  ]) {
    assert.equal(
      profileContextOf(values, jurisdiction),
      null,
      JSON.stringify(values),
    );
  }
});

test("SR-2. a selection from a profile records the context's filter and page with the card's path; without a context the path is the filter on page 1", () => {
  const context = {
    jurisdictionId: J_A,
    practiceAreaId: AREA,
    availability: "any",
    page: 3,
    refinements: NONE,
  };
  for (const path of ["instant", "scheduled"]) {
    assert.deepEqual(profileSelectionOf(ATTORNEY, J_A, context, path), {
      attorneyId: ATTORNEY,
      jurisdictionId: J_A,
      practiceAreaId: AREA,
      availability: "any",
      page: 3,
      requestPath: path,
      refinements: NONE,
    });
    // D1 interim: a direct link records the path as the filter, page 1.
    assert.deepEqual(profileSelectionOf(ATTORNEY, J_B, null, path), {
      attorneyId: ATTORNEY,
      jurisdictionId: J_B,
      practiceAreaId: null,
      availability: path,
      page: 1,
      requestPath: path,
      refinements: NONE,
    });
  }
  const selection = profileSelectionOf(ATTORNEY, J_A, context, "instant");
  assert.equal(
    selectionPath(selection),
    `/find-an-attorney/select?attorney=${ATTORNEY}&jurisdiction=${J_A}&practice_area=${AREA}&availability=any&page=3&path=instant`,
  );
  // The selection page reads the same values back, and its "Back to the
  // directory" is the list the client saw.
  assert.deepEqual(
    selectionOf({
      attorney: ATTORNEY,
      jurisdiction: J_A,
      practice_area: AREA,
      availability: "any",
      page: "3",
      path: "instant",
    }),
    selection,
  );
  assert.equal(directoryPathFor(selection), directoryPathOf(context));
  assert.equal(
    selectionOf({
      attorney: ATTORNEY,
      jurisdiction: J_A,
      availability: "any",
      page: "3",
      path: ["instant", "scheduled"],
    }),
    null,
  );
});

// DEV-001 release 6 (pass 17b) re-pin: the cards' Talk now and Schedule
// open the profile's booking panel (the profile address with the page's own
// filter and page, the tab and the chosen length), whose Continue sends the
// selection with the request path separately; the card follows booking
// readiness (cardStatusOf), and the panel's paths the profile's own.
test("SR-3. directory and home cards send the page's own filter and page to the profile, with the request path separately in the panel; Talk now and Schedule follow the attorney's own booking readiness", () => {
  const directory = codeOf(read("app/(public)/find-an-attorney/page.tsx"));
  assert.match(
    directory,
    /const seen = \{\n\s+attorneyId: entry\.attorneyId,\n\s+jurisdictionId: jurisdiction\.id,\n\s+practiceAreaId: query\.practiceAreaId,\n\s+availability: query\.availability,\n\s+page: results\.page,\n\s+refinements: query\.refinements,/,
  );
  assert.doesNotMatch(directory, /selectionPath\(|talkNowHref|scheduleHref/);
  assert.match(
    directory,
    /profileHref=\{profilePathFor\(entry\.attorneyId, seen\)\}/,
  );
  const home = codeOf(read("app/(public)/page.tsx"));
  assert.doesNotMatch(home, /selectionPath\(|talkNowHref|scheduleHref/);
  assert.match(
    home,
    /profileHref=\{profilePathFor\(entry\.attorneyId, seen\)\}/,
  );
  const choice = codeOf(read("src/presentation/attorney-card-choice.tsx"));
  assert.match(
    choice,
    /href: cardActionHref\(profileHref, "instant", chosen\)/,
  );
  assert.match(
    choice,
    /href: cardActionHref\(profileHref, "scheduled", chosen\)/,
  );
  // The card's path is never sent as the availability filter (the only
  // literal filter is the no-one-live state's "Show open times" directory
  // link, never a selection).
  assert.doesNotMatch(
    directory,
    /(?:const seen = \{|selectionPath\(\{)[^}]*availability: "(?:instant|scheduled)"/,
  );
  assert.equal(
    directory.match(/availability: "(?:instant|scheduled)"/g)?.length,
    1,
  );
  assert.match(
    directory,
    /href=\{directoryPathOf\(\{\n\s+\.\.\.context,\n\s+availability: "scheduled",\n\s+page: 1,\n\s+\}\)\}/,
  );
  const profile = codeOf(
    read("app/(public)/attorneys/[attorney]/profile-screen.tsx"),
  );
  assert.match(
    profile,
    /const context = profileContextOf\(\n\s+\{\n\s+practice_area: seen\.practice_area,\n\s+availability: seen\.availability,\n\s+page: seen\.page,\n\s+modality: seen\.modality,\n\s+duration: seen\.duration,\n\s+max_price: seen\.max_price,\n\s+\},\n\s+jurisdictionId,\n\s+\);/,
  );
  assert.match(
    profile,
    /profileSelectionOf\(\n\s+attorney,\n\s+jurisdictionId,\n\s+context,\n\s+"instant",\n\s+\)/,
  );
  assert.match(
    profile,
    /profileSelectionOf\(\n\s+attorney,\n\s+jurisdictionId,\n\s+context,\n\s+"scheduled",\n\s+\)/,
  );
  assert.doesNotMatch(profile, /availability: "(?:instant|scheduled)"/);
});

test("SR-4. the selection form posts the selection's own request path, never one derived from the availability filter", () => {
  const forms = codeOf(read("app/(public)/find-an-attorney/select/forms.tsx"));
  assert.match(forms, /const chosenPath = selection\.requestPath;/);
  assert.doesNotMatch(forms, /selection\.availability ===/);
  assert.match(
    forms,
    /<input\n\s+type="hidden"\n\s+name="availability"\n\s+value=\{selection\.availability\}/,
  );
  // The intake continuation keeps the path while the client starts a legal
  // matter.
  const start = codeOf(read("app/client/forms.tsx"));
  assert.match(
    start,
    /continuation\.requestPath === null \? null : \(\n\s+<input type="hidden" name="path" value=\{continuation\.requestPath\} \/>/,
  );
});
