// DEV-001: structured data (schema.org JSON-LD) on the public pages.
//
// SD-1 the builders answer only on a production deployment with a public
// origin, and only what the page shows; SD-2 no rating, review, price or
// quality claim is ever marked up; SD-3 the JSON text cannot end its script
// element; SD-4 the pages draw it from the single profile read.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import {
  attorneyProfileData,
  jsonLdText,
  websiteData,
} from "../src/application/structured-data.ts";

const read = (path) =>
  readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const production = {
  origin: new URL("https://rosuno.example"),
  production: true,
};
const facts = {
  displayName: "Mia Alvarez",
  practiceAreas: ["Family law", "Immigration"],
  headline: "Family and immigration matters",
  path: "/attorneys/aaa?jurisdiction=bbb",
};

test("SD-1. nothing is built outside production or without a public origin", () => {
  for (const context of [
    { origin: null, production: true },
    { origin: new URL("https://rosuno.example"), production: false },
  ]) {
    assert.equal(websiteData(context), null);
    assert.equal(attorneyProfileData(context, facts), null);
  }
  const site = websiteData(production);
  assert.deepEqual(
    site["@graph"].map((node) => node["@type"]),
    ["Organization", "WebSite"],
  );
  const profile = attorneyProfileData(production, facts);
  assert.deepEqual(
    profile["@graph"].map((node) => node["@type"]),
    ["ProfilePage", "Person", "BreadcrumbList"],
  );
  const person = profile["@graph"][1];
  assert.equal(person.name, "Mia Alvarez");
  assert.equal(person.jobTitle, "Attorney");
  assert.deepEqual(person.knowsAbout, ["Family law", "Immigration"]);
  assert.equal(
    person.url,
    "https://rosuno.example/attorneys/aaa?jurisdiction=bbb",
  );
});

test("SD-2. no rating, review, price or quality claim is marked up", () => {
  const text = jsonLdText(attorneyProfileData(production, facts));
  assert.doesNotMatch(
    text,
    /aggregateRating|ratingValue|reviewCount|"review"|offers|priceRange|award|specializ/i,
  );
  const source = read("src/application/structured-data.ts");
  assert.doesNotMatch(
    source.replace(/\/\/.*$/gm, ""),
    /aggregateRating|ratingValue|reviewCount|AggregateOffer|priceRange/,
  );
});

test("SD-3. the JSON text cannot end its script element", () => {
  const text = jsonLdText(
    attorneyProfileData(production, {
      ...facts,
      displayName: "</script><script>alert(1)</script> &  ",
    }),
  );
  assert.ok(!text.includes("<"));
  assert.ok(!text.includes(">"));
  assert.ok(!text.includes(" "));
  assert.equal(
    JSON.parse(text)["@graph"][1].name.startsWith("</script>"),
    true,
  );
});

test("SD-4. the pages draw it, the profile from its single read", () => {
  const profile = read("app/(public)/attorneys/[attorney]/page.tsx");
  assert.match(profile, /<StructuredData data=\{structured\} \/>/);
  assert.match(
    profile,
    /await readProfileForLink\(attorney, query\.jurisdiction\)/,
  );
  assert.match(
    read("app/(public)/page.tsx"),
    /<StructuredData data=\{websiteData\(/,
  );
});
