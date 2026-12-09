import { test } from "node:test";
import assert from "node:assert/strict";
import {
  classifyChain, dedupeShops, normalizeStreet, normalizePhone, phoneAddressKey,
  isOpenAt, opensByOnWeekdays, phoneRepairFlags, phoneRepairDisplacement,
} from "../lib/phone-repair.js";
import { scoreBusiness } from "../lib/scoring.js";
import { loadConfig } from "../lib/config.js";
import { getVertical, validatePack } from "../lib/verticals/index.js";
import { makeBusiness } from "./helpers.js";

const CFG = loadConfig();
const CHAINS = CFG.phoneRepair.chains;
const WEIGHTS = CFG.weights;
const PR_WEIGHTS = { ...WEIGHTS.displacement, ...WEIGHTS.displacement_profiles.phone_repair };
const ICP = new Set(["phone_repair"]);

// ---------- chains ----------

test("national repair chains, big box stores and corporate carrier stores are excluded", () => {
  const cases = [
    ["uBreakiFix by Asurion", "uBreakiFix"],
    ["Asurion Tech Repair & Solutions", "Asurion"],
    ["CPR Cell Phone Repair Katy", "CPR Cell Phone Repair"],
    ["Batteries Plus Bulbs", "Batteries Plus"],
    ["Best Buy", "Best Buy"],
    ["Walmart Supercenter", "Walmart"],
    ["AT&T Store", "AT&T Store"],
    ["T-Mobile", "T-Mobile"],
    ["Verizon", "Verizon"],
  ];
  for (const [name, brand] of cases) {
    assert.deepEqual(classifyChain({ name }, CHAINS), { action: "exclude", brand }, name);
  }
});

test("Apple stores are caught by their website, not by the word Apple", () => {
  assert.equal(classifyChain({ name: "Apple Memorial City", website: "https://www.apple.com/retail/memorialcity/" }, CHAINS).action, "exclude");
  // An independent shop that fixes iPhones keeps its place.
  assert.equal(classifyChain({ name: "Apple Fix Pros", website: "https://applefixpros.com" }, CHAINS).action, null);
});

test("carrier dealers are flagged to check, not excluded, even with a carrier's name", () => {
  for (const name of ["Cricket Wireless Authorized Retailer", "Metro by T-Mobile", "Boost Mobile", "Verizon Authorized Retailer - Victra"]) {
    assert.equal(classifyChain({ name }, CHAINS).action, "check", name);
  }
  assert.equal(classifyChain({ name: "Metro by T-Mobile" }, CHAINS).brand, "Metro by T-Mobile");
});

test("an independent shop is neither", () => {
  assert.deepEqual(classifyChain({ name: "Fruit Fix Katy" }, CHAINS), { action: null, brand: null });
  assert.deepEqual(classifyChain({ name: "" }, CHAINS), { action: null, brand: null });
});

// ---------- dedupe ----------

test("street normalization agrees across Google and the permit file", () => {
  assert.equal(normalizeStreet("6037 Fry Rd Ste 144, Katy, TX 77449, USA"), "6037 fry rd");
  assert.equal(normalizeStreet("6037 FRY ROAD STE 144"), "6037 fry rd");
  assert.equal(normalizeStreet("1560 South Mason Road #17, Katy"), "1560 s mason rd");
  assert.equal(normalizePhone("+1 281-555-0100"), "2815550100");
  assert.equal(normalizePhone("(281) 555-0100"), "2815550100");
  assert.equal(normalizePhone("555-0100"), "");
});

test("dedupe drops a listing whose place_id is already known", () => {
  const known = [{ place_id: "A", phone: "(281) 555-0100", address: "1 Fry Rd, Katy, TX 77449" }];
  const { fresh, duplicates } = dedupeShops(known, [{ place_id: "A", name: "Same" }, { place_id: "B", name: "New" }]);
  assert.deepEqual(fresh.map((b) => b.place_id), ["B"]);
  assert.equal(duplicates.length, 0);
});

test("dedupe catches a second listing with the same phone and street address", () => {
  const known = [{ place_id: "A", phone: "(281) 555-0100", address: "1 Fry Rd Ste 5, Katy, TX 77449, USA" }];
  const incoming = [
    { place_id: "B", phone: "+1 281-555-0100", address: "1 Fry Road, Katy, TX 77449" },
    { place_id: "C", phone: "(281) 555-0100", address: "99 Mason Rd, Katy, TX 77450" }, // same phone, other address
    { place_id: "D", phone: "(281) 555-0199", address: "1 Fry Rd, Katy, TX 77449" },   // same address, other phone
  ];
  const { fresh, duplicates } = dedupeShops(known, incoming);
  assert.deepEqual(duplicates.map((d) => [d.business.place_id, d.of]), [["B", "A"]]);
  assert.deepEqual(fresh.map((b) => b.place_id), ["C", "D"]);
});

test("dedupe catches duplicates inside one batch, and listings with no phone are kept", () => {
  const incoming = [
    { place_id: "X", phone: "281-555-0123", address: "5 Main St, Katy" },
    { place_id: "Y", phone: "2815550123", address: "5 Main Street, Katy" },
    { place_id: "X", phone: "281-555-0123", address: "5 Main St, Katy" },
    { place_id: "Z", phone: null, address: "5 Main St, Katy" },
  ];
  const { fresh, duplicates } = dedupeShops([], incoming);
  assert.deepEqual(fresh.map((b) => b.place_id), ["X", "Z"]);
  assert.deepEqual(duplicates.map((d) => [d.business.place_id, d.of]), [["Y", "X"]]);
  assert.equal(phoneAddressKey({ phone: null, address: "5 Main St" }), null);
});

// ---------- hours ----------

function weekly(openHour, closeHour, days = [1, 2, 3, 4, 5, 6]) {
  return {
    periods: days.map((day) => ({
      open: { day, hour: openHour, minute: 0 },
      close: { day, hour: closeHour, minute: 0 },
    })),
  };
}

test("open by 10 on weekdays", () => {
  assert.equal(opensByOnWeekdays(weekly(9, 19)), true);
  assert.equal(opensByOnWeekdays(weekly(10, 19)), true);  // opening at 10 counts
  assert.equal(opensByOnWeekdays(weekly(11, 19)), false);
  assert.equal(opensByOnWeekdays(weekly(9, 19, [1, 2, 3, 4])), false); // closed Friday
  assert.equal(opensByOnWeekdays(null), null);
});

test("open around the clock and overnight periods", () => {
  assert.equal(isOpenAt({ periods: [{ open: { day: 0, hour: 0, minute: 0 } }] }, 3, 600), true);
  // Saturday 8pm to Monday 2am covers Sunday noon.
  const late = { periods: [{ open: { day: 6, hour: 20 }, close: { day: 1, hour: 2 } }] };
  assert.equal(isOpenAt(late, 0, 720), true);
  assert.equal(isOpenAt(late, 2, 720), false);
});

// ---------- scoring ----------

function shop(o = {}) {
  return makeBusiness({
    place_id: "pr1", name: "Fruit Fix", category: "phone_repair", address: "1 Fry Rd, Katy, TX 77449",
    review_count: 250, rating: 4.6, website: "https://fruitfix.example", hours: weekly(9, 19),
    processor: [], ...o,
  });
}

test("the phone repair pack is registered, valid and walk-in", () => {
  const p = getVertical("phone_repair");
  assert.deepEqual(validatePack(p), []);
  assert.equal(p.walk_in, true);
  assert.deepEqual(p.search.text_queries, ["phone repair", "cell phone repair", "iPhone screen repair", "computer and phone repair"]);
});

test("weights: a busy, well-rated, early-opening shop reaches Hot", () => {
  const { score } = phoneRepairDisplacement(shop(), PR_WEIGHTS);
  // 45 reviews + 5 rating + 15 open early + 5 tiebreak
  assert.equal(score, 70);
  const lead = scoreBusiness(shop(), WEIGHTS, ICP);
  assert.equal(lead.track, "displacement");
  assert.equal(lead.score, 70);
  assert.equal(lead.bucket, "hot");
});

test("weights: review count scales up to its cap", () => {
  const half = phoneRepairDisplacement(shop({ review_count: 125 }), PR_WEIGHTS).score;
  const capped = phoneRepairDisplacement(shop({ review_count: 900 }), PR_WEIGHTS).score;
  assert.equal(half, 23 + 5 + 15 + 5);
  assert.equal(capped, 70);
});

test("weights: rating boost only at 4.0 and up", () => {
  const at4 = phoneRepairDisplacement(shop({ rating: 4.0 }), PR_WEIGHTS).score;
  const below = phoneRepairDisplacement(shop({ rating: 3.9 }), PR_WEIGHTS).score;
  assert.equal(at4 - below, 5);
});

test("weights: opening late loses the early points; unknown hours are neutral", () => {
  assert.equal(phoneRepairDisplacement(shop({ hours: weekly(11, 19) }), PR_WEIGHTS).score, 55);
  const unknown = phoneRepairDisplacement(shop({ hours: null }), PR_WEIGHTS);
  assert.equal(unknown.score, 55);
  assert.ok(unknown.why.includes("hours not listed"));
});

test("flags: Square or Clover is a displacement flag and a small boost", () => {
  const sq = scoreBusiness(shop({ processor: ["Square"] }), WEIGHTS, ICP);
  assert.equal(sq.score, 80);
  assert.ok(sq.why.some((w) => /Square on site: switch candidate/.test(w)));
  assert.deepEqual(phoneRepairFlags(shop({ processor: ["Clover"] })).map((f) => f.code), ["pos"]);
});

test("flags: repair software with built-in payments is a penalty and a flag", () => {
  const rd = scoreBusiness(shop({ processor: ["RepairDesk"] }), WEIGHTS, ICP);
  assert.equal(rd.score, 50);
  assert.ok(rd.why.some((w) => /RepairDesk repair software/.test(w)));
  const flags = phoneRepairFlags(shop({ processor: ["RepairDesk"] }));
  assert.deepEqual(flags, [{ code: "repair_software", label: "RepairDesk: built-in payments" }]);
});

test("flags: repair software is a penalty on the Greenfield track too", () => {
  const plain = scoreBusiness(shop({ review_count: 3 }), WEIGHTS, ICP);
  const rd = scoreBusiness(shop({ review_count: 3, processor: ["RepairShopr"] }), WEIGHTS, ICP);
  assert.equal(plain.track, "greenfield");
  assert.equal(plain.score - rd.score, 20);
});

test("weights: no website is neutral", () => {
  const withSite = phoneRepairDisplacement(shop(), PR_WEIGHTS).score;
  const noSite = phoneRepairDisplacement(shop({ website: null }), PR_WEIGHTS);
  assert.equal(noSite.score, withSite);
  assert.ok(noSite.why.includes("no website listed"));
});

test("flags: new this month is a boost on either track", () => {
  const base = scoreBusiness(shop({ rating: 3.5 }), WEIGHTS, ICP).score;
  const fresh = scoreBusiness(shop({ rating: 3.5, new_this_month: true }), WEIGHTS, ICP);
  assert.equal(fresh.score - base, 10);
  assert.ok(fresh.why.includes("new this month"));
  const gBase = scoreBusiness(shop({ review_count: 2 }), WEIGHTS, ICP).score;
  const gNew = scoreBusiness(shop({ review_count: 2, new_this_month: true }), WEIGHTS, ICP).score;
  assert.equal(gNew - gBase, 10);
});

test("flags: a carrier dealer carries a check flag", () => {
  const flags = phoneRepairFlags(shop({ chain_check: "Cricket" }));
  assert.deepEqual(flags, [{ code: "chain_check", label: "Check: carrier dealer (Cricket)" }]);
  assert.ok(scoreBusiness(shop({ chain_check: "Cricket" }), WEIGHTS, ICP).why.includes("check: carrier dealer (Cricket)"));
});

test("scores stay within 0 to 100", () => {
  const worst = scoreBusiness(shop({ review_count: 8, rating: 2, hours: weekly(12, 18), processor: ["RepairDesk"] }), WEIGHTS, ICP);
  assert.ok(worst.score >= 0);
  const best = scoreBusiness(shop({ processor: ["Square"], new_this_month: true }), WEIGHTS, ICP);
  assert.ok(best.score <= 100);
});

test("phone repair chips carry no em dashes", () => {
  const lead = scoreBusiness(shop({ processor: ["Square", "RepairDesk"], new_this_month: true, chain_check: "Boost Mobile", website: null }), WEIGHTS, ICP);
  for (const w of lead.why) assert.doesNotMatch(w, /—/, w);
  for (const f of phoneRepairFlags(shop({ processor: ["Square", "RepairDesk"], new_this_month: true, chain_check: "Boost Mobile" }))) {
    assert.doesNotMatch(f.label, /—/);
  }
});

test("other verticals score exactly as before", () => {
  const auto = makeBusiness({ category: "auto_repair", review_count: 120, rating: 4.7, processor: ["Tekmetric"] });
  const a = scoreBusiness(auto, WEIGHTS, new Set(["auto_repair"]));
  const b = scoreBusiness({ ...auto, new_this_month: true }, WEIGHTS, new Set(["auto_repair"]));
  assert.equal(a.score, b.score);
});
