import { test } from "node:test";
import assert from "node:assert/strict";
import { composeRoute, ensureRouteDay, routeView, startFromEnv } from "../lib/route-day.js";
import { demoRouteLeads } from "../lib/demo-route.js";
import { loadConfig } from "../lib/config.js";
import { GET as routeGET, ownerPatch } from "../api/route.js";
import { authorized } from "../api/cron.js";
import { setEnvLines } from "../scripts/phone-repair.js";

const PR = loadConfig().phoneRepair;
// Wed 9 Dec 2026, and the weekend after.
const WED = "2026-12-09";

function fakeStore(leads, days = []) {
  const stored = [...days];
  return {
    stored,
    loadDay: async (d) => stored.find((x) => x.day === d) || null,
    lastDay: async (d) => stored.filter((x) => x.day < d).sort((a, b) => (a.day < b.day ? 1 : -1))[0] || null,
    loadLeads: async () => leads,
    saveDay: async (plan) => { if (!stored.some((x) => x.day === plan.day)) stored.push(plan); },
  };
}

test("no route on a weekend", () => {
  assert.equal(composeRoute({ leads: demoRouteLeads(), lastDay: null, today: "2026-12-12", pr: PR, start: null }), null);
});

test("the zone rotates one a weekday, wraps, and skips the weekend", async () => {
  const store = fakeStore(demoRouteLeads());
  const zones = [];
  for (const d of ["2026-12-07", "2026-12-08", "2026-12-09", "2026-12-10", "2026-12-11", "2026-12-14"]) {
    zones.push((await ensureRouteDay(store, { today: d, pr: PR, start: null })).zone);
  }
  assert.deepEqual(zones, ["katy", "energy_corridor", "westchase", "alief", "katy", "energy_corridor"]);
  assert.equal(await ensureRouteDay(store, { today: "2026-12-12", pr: PR, start: null }), null);
});

test("a day keeps its route once built", async () => {
  const store = fakeStore(demoRouteLeads());
  const first = await ensureRouteDay(store, { today: "2026-12-07", pr: PR, start: null });
  store.loadLeads = async () => [];
  const again = await ensureRouteDay(store, { today: "2026-12-07", pr: PR, start: null });
  assert.deepEqual(again.lead_ids, first.lead_ids);
  assert.equal(store.stored.length, 1);
});

test("the start point picks the first stop and nothing else", () => {
  const leads = demoRouteLeads();
  const nearOldTown = { lat: 29.787, lng: -95.824 };
  const plan = composeRoute({ leads, lastDay: null, today: "2026-12-07", pr: PR, start: nearOldTown });
  const view = routeView(plan, leads, PR);
  assert.equal(view.stops[0].name, "Old Town Phone and Tablet");
  const text = JSON.stringify(view);
  assert.doesNotMatch(text, /29\.787,|-95\.824/);
  assert.ok(!view.links[0].url.includes("origin="));
  for (const s of view.stops) assert.ok(!("lat" in s) && !("lng" in s));
});

test("the view keeps stored order and skips deleted leads", () => {
  const leads = demoRouteLeads();
  const day = { day: WED, zone: "katy", zone_index: 0, lead_ids: [9003, 9999, 9001] };
  const view = routeView(day, leads, PR);
  assert.deepEqual(view.stops.map((s) => [s.stop, s.id]), [[1, 9003], [2, 9001]]);
  assert.equal(view.zone.label, "Katy");
  assert.deepEqual(routeView(null, leads, PR).stops, []);
});

test("start point comes only from both env values", () => {
  assert.deepEqual(startFromEnv({ ROUTE_START_LAT: "29.7", ROUTE_START_LNG: "-95.7" }), { lat: 29.7, lng: -95.7 });
  assert.equal(startFromEnv({ ROUTE_START_LAT: "29.7" }), null);
  assert.equal(startFromEnv({ ROUTE_START_LAT: "x", ROUTE_START_LNG: "-95.7" }), null);
});

test("the route API never returns the start point, as JSON or CSV", async () => {
  const saved = { lat: process.env.ROUTE_START_LAT, lng: process.env.ROUTE_START_LNG };
  process.env.ROUTE_START_LAT = "29.81234";
  process.env.ROUTE_START_LNG = "-95.76543";
  try {
    const j = await (await routeGET(new Request("http://x/api/route?demo=1"))).text();
    const c = await (await routeGET(new Request("http://x/api/route?demo=1&format=csv"))).text();
    for (const out of [j, c]) assert.doesNotMatch(out, /29\.81234|95\.76543/);
    assert.doesNotMatch(c, /google\.com\/maps/);
    assert.equal(JSON.parse(j).stops.length, 12);
  } finally {
    if (saved.lat === undefined) delete process.env.ROUTE_START_LAT; else process.env.ROUTE_START_LAT = saved.lat;
    if (saved.lng === undefined) delete process.env.ROUTE_START_LNG; else process.env.ROUTE_START_LNG = saved.lng;
  }
});

test("the live route needs the passphrase", async () => {
  const r = await routeGET(new Request("http://x/api/route"));
  assert.equal(r.status, 401);
});

test("an owner typed by hand keeps the permit's company beside it", () => {
  const permit = { name: null, entity: "Fruit Fix Katy LLC", source: "comptroller", confidence: "entity_only" };
  assert.deepEqual(ownerPatch(permit, "  Ana   Ruiz "), { ...permit, name: "Ana Ruiz", title: "Owner", source: "manual" });
  assert.equal(ownerPatch(null, "").name, null);
});

test("cron runs only with the secret", () => {
  const req = (h) => new Request("http://x/api/cron?job=route", { headers: h });
  assert.equal(authorized(req({ authorization: "Bearer s3cret" }), "s3cret"), true);
  assert.equal(authorized(req({ authorization: "Bearer nope" }), "s3cret"), false);
  assert.equal(authorized(req({}), ""), false);
});

test("set-start rewrites only its two lines in .env", () => {
  const before = "GOOGLE_PLACES_API_KEY=k\nROUTE_START_LAT=1\n";
  assert.equal(setEnvLines(before, { ROUTE_START_LAT: "29.8", ROUTE_START_LNG: "-95.7" }),
    "GOOGLE_PLACES_API_KEY=k\nROUTE_START_LAT=29.8\nROUTE_START_LNG=-95.7\n");
  assert.equal(setEnvLines("", { A: "1" }), "A=1\n");
});

test("a come-back needs a date before anything is written", async () => {
  const { POST } = await import("../api/desk.js");
  const keep = { p: process.env.APP_PASSPHRASE, u: process.env.SUPABASE_URL, k: process.env.SUPABASE_SERVICE_KEY };
  Object.assign(process.env, { APP_PASSPHRASE: "pw", SUPABASE_URL: "http://127.0.0.1:9", SUPABASE_SERVICE_KEY: "k" });
  try {
    const r = await POST(new Request("http://x/api/desk", {
      method: "POST", headers: { "x-app-passphrase": "pw" },
      body: JSON.stringify({ action: "outcome", lead_id: 1, outcome: "come_back" }),
    }));
    assert.equal(r.status, 400);
    assert.match((await r.json()).error, /day to come back/);
  } finally {
    for (const [k, v] of [["APP_PASSPHRASE", keep.p], ["SUPABASE_URL", keep.u], ["SUPABASE_SERVICE_KEY", keep.k]]) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
  }
});

test("set-start takes the first line, so Enter is enough", async () => {
  const { readFirstLine } = await import("../scripts/phone-repair.js");
  const { PassThrough } = await import("node:stream");
  const typed = new PassThrough();
  const line = readFirstLine(typed);
  typed.write("123 Example ");
  typed.write("St\r\nleftover");
  assert.equal(await line, "123 Example St");
  const piped = new PassThrough();
  const whole = readFirstLine(piped);
  piped.end("1 Main St");
  assert.equal(await whole, "1 Main St");
});
