import { test } from "node:test";
import assert from "node:assert/strict";
import { runRefresh, isNewThisMonth, screen, cityFrom } from "../lib/phone-repair-refresh.js";
import { loadConfig } from "../lib/config.js";
import { business } from "../lib/models.js";

const CFG = loadConfig();
const NOW = new Date("2026-12-01T12:00:00Z");
const HOURS = { periods: [1, 2, 3, 4, 5, 6].map((day) => ({ open: { day, hour: 9 }, close: { day, hour: 19 } })) };

// A stable number per id, so every fake shop has its own phone and address.
function num(id) {
  return [...String(id)].reduce((n, c) => n * 31 + c.charCodeAt(0), 7) % 9000;
}

function shop(id, o = {}) {
  return business({
    place_id: id, name: `Shop ${id}`, category: "phone_repair", primary_type: "electronics_store",
    address: `${100 + num(id)} Fry Rd, Katy, TX 77449, USA`, zip: "77449", phone: `(281) 555-${String(1000 + num(id)).slice(-4)}`,
    website: null, rating: 4.5, review_count: 120, business_status: "OPERATIONAL", hours: HOURS,
    lat: 29.8, lng: -95.7, source: "territory_sweep", ...o,
  });
}

// A fake world: what each query returns and what each place id looks like.
function world({ listings, stored = [], excluded = [], seedMonth = null, failDetails = [] }) {
  const calls = { search: 0, details: [], saved: null, excluded: null, done: null, scans: [], owners: [] };
  const store = {
    loadLeads: async () => stored.map((r) => ({ ...r })),
    loadExcluded: async () => excluded,
    seedMonth: async () => seedMonth,
    saveLeads: async (rows) => { calls.saved = rows; },
    saveExcluded: async (rows) => { calls.excluded = rows; },
    markDone: async (m) => { calls.done = m; },
  };
  const deps = {
    store,
    now: NOW,
    searchIds: async (q) => { calls.search++; return q.startsWith("phone repair near 77449") ? Object.keys(listings) : []; },
    details: async (id) => {
      calls.details.push(id);
      if (failDetails.includes(id)) throw new Error("500");
      return listings[id] ? { ...listings[id] } : null;
    },
    scanSite: async (url) => { calls.scans.push(url); return url.includes("square") ? { processor: ["Square"] } : { processor: [] }; },
    lookupOwner: async (b) => { calls.owners.push(b.place_id); return b.place_id === "A" ? { name: "Ana Ruiz", source: "comptroller" } : null; },
  };
  return { deps, calls };
}

test("every query runs for every ZIP", async () => {
  const { deps, calls } = world({ listings: {} });
  const out = await runRefresh(CFG, deps);
  assert.equal(calls.search, 12 * 4);
  assert.equal(out.searched, 48);
});

test("new shops are looked up, scanned, matched to a permit, scored and saved", async () => {
  const { deps, calls } = world({ listings: { A: shop("A", { website: "https://square-shop.example" }), B: shop("B") } });
  const out = await runRefresh(CFG, deps);
  assert.equal(out.added, 2);
  assert.deepEqual(calls.scans, ["https://square-shop.example"]);
  const a = calls.saved.find((r) => r.place_id === "A");
  assert.equal(a.vertical, "phone_repair");
  assert.equal(a.zip, "77449");
  assert.equal(a.owner.name, "Ana Ruiz");
  assert.deepEqual(a.flags.map((f) => f.code), ["pos"]);
  assert.ok(a.campaign.walk_in);
  assert.equal(calls.saved.find((r) => r.place_id === "B").owner, null); // no permit: left blank
  assert.equal(out.complete, true);
  assert.equal(calls.done, "2026-12");
});

test("stored shops are not looked up again, except the top ones by score", async () => {
  const stored = Array.from({ length: 30 }, (_, i) => ({
    ...shop(`S${i}`), id: i + 1, score: i, status: "to_call", first_seen_at: "2026-10-01T00:00:00Z", flags: [],
  }));
  const listings = Object.fromEntries(stored.map((r) => [r.place_id, shop(r.place_id, { review_count: 999 })]));
  const { deps, calls } = world({ listings, stored, seedMonth: "2026-10" });
  const out = await runRefresh(CFG, deps);
  assert.equal(out.unknown, 0);
  assert.equal(calls.details.length, 25);
  // The top 25 by score are S5..S29.
  assert.ok(!calls.details.includes("S0"));
  assert.ok(calls.details.includes("S29"));
  assert.equal(calls.saved.find((r) => r.place_id === "S29").review_count, 999);
  assert.equal(calls.saved.find((r) => r.place_id === "S0").review_count, 120);
});

test("chains are excluded with a reason and never looked up again", async () => {
  const listings = {
    U: shop("U", { name: "uBreakiFix by Asurion" }),
    M: shop("M", { name: "Metro by T-Mobile" }),
    O: shop("O", { address: "1 Main St, Houston, TX 77001, USA", zip: "77001" }),
    R: shop("R", { primary_type: "shopping_mall" }),
    C: shop("C", { business_status: "CLOSED_PERMANENTLY" }),
  };
  const first = world({ listings });
  const out = await runRefresh(CFG, first.deps);
  const reasons = Object.fromEntries(first.calls.excluded.map((x) => [x.place_id, x.reason]));
  assert.deepEqual(reasons, {
    U: "chain: uBreakiFix", O: "outside territory", R: "not a repair shop (shopping_mall)", C: "closed",
  });
  assert.deepEqual(out.excluded, { chain: 1, "outside territory": 1, "not a repair shop (shopping_mall)": 1, closed: 1 });
  // The carrier dealer is kept and flagged.
  const m = first.calls.saved.find((r) => r.place_id === "M");
  assert.deepEqual(m.flags, [{ code: "chain_check", label: "Check: carrier dealer (Metro by T-Mobile)", brand: "Metro by T-Mobile" }]);

  // Next month the excluded ids are skipped without a details call.
  const second = world({ listings, excluded: Object.keys(reasons), stored: [{ ...m, id: 1, status: "to_call", first_seen_at: NOW.toISOString() }] });
  await runRefresh(CFG, second.deps);
  assert.deepEqual(second.calls.details.filter((id) => id !== "M"), []);
});

test("a second listing of a stored shop is excluded as a duplicate", async () => {
  const stored = [{ ...shop("A"), id: 1, score: 50, status: "to_call", first_seen_at: "2026-10-01T00:00:00Z", flags: [] }];
  const listings = { A: shop("A"), A2: shop("A2", { phone: shop("A").phone, address: shop("A").address }) };
  const { deps, calls } = world({ listings, stored });
  await runRefresh(CFG, deps);
  assert.deepEqual(calls.excluded, [{ place_id: "A2", vertical: "phone_repair", name: "Shop A2", address: shop("A").address, reason: "duplicate of A" }]);
  assert.equal(calls.saved.length, 1);
});

test("new this month: first seen in the latest refresh, but not in the seed month", async () => {
  assert.equal(isNewThisMonth("2026-12-01T12:00:00Z", "2026-12", "2026-10"), true);
  assert.equal(isNewThisMonth("2026-11-20T12:00:00Z", "2026-12", "2026-10"), false);
  assert.equal(isNewThisMonth("2026-12-01T12:00:00Z", "2026-12", "2026-12"), false);

  // Seed run: nothing is new.
  const seed = world({ listings: { A: shop("A") } });
  await runRefresh(CFG, seed.deps);
  assert.deepEqual(seed.calls.saved[0].flags, []);

  // A later month: the newcomer is flagged and boosted; last month's is not.
  const stored = [{ ...shop("OLD"), id: 1, score: 40, status: "to_call", first_seen_at: "2026-11-02T00:00:00Z",
    flags: [{ code: "new_this_month", label: "New this month" }] }];
  const later = world({ listings: { NEW: shop("NEW") }, stored, seedMonth: "2026-10" });
  await runRefresh(CFG, later.deps);
  const fresh = later.calls.saved.find((r) => r.place_id === "NEW");
  const old = later.calls.saved.find((r) => r.place_id === "OLD");
  assert.ok(fresh.flags.some((f) => f.code === "new_this_month"));
  assert.ok(!old.flags.some((f) => f.code === "new_this_month"));
  assert.equal(fresh.score - old.score, 10);
});

test("a failed lookup leaves the run incomplete so the next one retries it", async () => {
  const { deps, calls } = world({ listings: { A: shop("A"), B: shop("B") }, failDetails: ["B"] });
  const out = await runRefresh(CFG, deps);
  assert.equal(out.added, 1);
  assert.equal(out.complete, false);
  assert.equal(calls.done, null);
  assert.ok(!(calls.excluded || []).some((x) => x.place_id === "B"));
});

test("a run past its deadline saves what it finished and is not complete", async () => {
  const { deps, calls } = world({ listings: { A: shop("A") } });
  const out = await runRefresh(CFG, { ...deps, deadline: Date.now() - 1 });
  assert.equal(out.complete, false);
  assert.equal(out.added, 0);
  assert.equal(calls.done, null);
});

test("every search failing is an error, not an empty month", async () => {
  const { deps } = world({ listings: {} });
  await assert.rejects(runRefresh(CFG, { ...deps, searchIds: async () => { throw new Error("403 key"); } }), /Every territory search failed/);
});

test("a shop Google now lists as closed keeps its row but leaves the route", async () => {
  const stored = [{ ...shop("A"), id: 1, score: 90, status: "to_call", first_seen_at: "2026-10-01T00:00:00Z", flags: [] }];
  const { deps, calls } = world({ listings: { A: shop("A", { business_status: "CLOSED_PERMANENTLY" }) }, stored, seedMonth: "2026-10" });
  await runRefresh(CFG, deps);
  assert.ok(calls.saved[0].flags.some((f) => f.code === "closed"));
});

test("screen and city helpers", () => {
  assert.equal(screen(null, CFG.phoneRepair), "listing removed");
  assert.equal(screen(shop("A"), CFG.phoneRepair), null);
  assert.equal(cityFrom("1 Westheimer Rd, Houston, TX 77082, USA"), "Houston");
  assert.equal(cityFrom(""), "Katy");
});
