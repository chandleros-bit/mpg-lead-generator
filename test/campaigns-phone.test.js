import { test } from "node:test";
import assert from "node:assert/strict";
import { walkInScript, WALK_IN_NOTE, generateCampaign } from "../lib/campaigns.js";
import { PERSONAL, makeBusiness } from "./helpers.js";

const MARKET = { city: "Katy", state: "TX" };
const script = walkInScript(PERSONAL, MARKET);

function campaign(track = "displacement") {
  const business = makeBusiness({ category: "phone_repair", name: "Fruit Fix" });
  return generateCampaign({ business, track, score: 70, bucket: "hot", why: [] }, PERSONAL, MARKET);
}

test("the walk-in script reads in under thirty seconds", () => {
  const words = script.split(/\s+/).filter(Boolean).length;
  // 150 words a minute is an easy talking pace: 75 words is thirty seconds.
  assert.ok(words <= 75, `${words} words`);
});

test("the offer is a free statement audit, framed in dollars a year", () => {
  assert.match(script, /free statement audit/i);
  assert.match(script, /in dollars/i);
  assert.match(script, /a year/i);
});

test("no savings are promised before the statement is read", () => {
  assert.match(script, /won't promise any savings until I've read it/);
  assert.doesNotMatch(script, /\d+\s?%|save you \$|guarantee/i);
});

test("Texas: dual pricing or cash discount, never surcharging", () => {
  assert.match(script, /dual pricing or a cash discount/);
  assert.match(WALK_IN_NOTE, /Never surcharging/);
  const c = campaign();
  for (const text of [script, c.email1_body, c.email2_body, c.sms, c.voicemail]) {
    assert.doesNotMatch(text, /surcharg/i, text);
  }
});

test("no em dashes anywhere in phone repair copy", () => {
  for (const track of ["displacement", "greenfield"]) {
    const c = campaign(track);
    for (const [k, v] of Object.entries(c)) {
      if (typeof v === "string") assert.doesNotMatch(v, /—/, `${track}.${k}`);
    }
  }
  assert.doesNotMatch(WALK_IN_NOTE, /—/);
});

test("both tracks carry the walk-in script", () => {
  assert.equal(campaign("displacement").walk_in, script);
  assert.equal(campaign("greenfield").walk_in, script);
  assert.match(script, /^Hi, is the owner around\? I'm Chandler with Media Payments Group\./);
});
