import { test } from "node:test";
import assert from "node:assert/strict";
import {
  selectStops, orderNearestNeighbor, numberStops, mapsLinks, directionsUrl, routeCsv,
  haversineKm, visitStatus,
} from "../lib/route.js";

const TODAY = "2026-12-09";
const ZIPS = ["77449", "77450"];

function lead(id, o = {}) {
  return {
    id, place_id: `pid${id}`, name: `Shop ${id}`, address: `${id} Fry Rd, Katy, TX 77449, USA`,
    zip: "77449", status: "to_call", last_outcome: null, callback_on: null, score: 50,
    lat: 29.8, lng: -95.7, ...o,
  };
}

test("route takes new shops and due come-backs in the zone, by score", () => {
  const leads = [
    lead(1, { score: 40 }),
    lead(2, { score: 90 }),
    lead(3, { score: 70, last_outcome: "come_back", callback_on: "2026-12-09" }), // due today
    lead(4, { score: 95, last_outcome: "come_back", callback_on: "2026-12-10" }), // not yet
    lead(5, { score: 99, zip: "77084" }),                                         // other zone
    lead(6, { score: 80, status: "worked", last_outcome: "talked" }),
    lead(7, { score: 85, status: "dnc", last_outcome: "dnc" }),
    lead(8, { score: 60, last_outcome: "come_back", callback_on: "2026-12-01" }), // overdue
    lead(9, { score: 75, last_outcome: "no_answer" }),                            // a call attempt, not new
  ];
  const picked = selectStops(leads, { zips: ZIPS, today: TODAY, count: 20 }).map((l) => l.id);
  assert.deepEqual(picked, [2, 3, 8, 1]);
});

test("route is capped at the configured count, best scores kept", () => {
  const leads = Array.from({ length: 30 }, (_, i) => lead(i + 1, { score: i }));
  const picked = selectStops(leads, { zips: ZIPS, today: TODAY, count: 20 });
  assert.equal(picked.length, 20);
  assert.equal(picked[0].score, 29);
  assert.equal(picked[19].score, 10);
});

test("haversine is roughly right", () => {
  // One degree of latitude is about 111 km.
  const km = haversineKm({ lat: 29, lng: -95 }, { lat: 30, lng: -95 });
  assert.ok(km > 110 && km < 112, String(km));
});

test("nearest neighbor always drives to the closest unvisited shop", () => {
  const start = { lat: 0, lng: 0 };
  const stops = [
    lead("far", { lat: 0, lng: 0.3 }),
    lead("near", { lat: 0, lng: 0.1 }),
    lead("mid", { lat: 0, lng: 0.2 }),
    lead("back", { lat: 0, lng: -0.05 }),
  ];
  const order = orderNearestNeighbor(start, stops).map((s) => s.id);
  // Closest to start is "back" (0.05), then from there "near" (0.15), "mid", "far".
  assert.deepEqual(order, ["back", "near", "mid", "far"]);
});

test("shops without coordinates go last instead of being dropped", () => {
  const stops = [lead("x", { lat: null, lng: null }), lead("a", { lat: 0, lng: 0.1 })];
  assert.deepEqual(orderNearestNeighbor({ lat: 0, lng: 0 }, stops).map((s) => s.id), ["a", "x"]);
});

test("ordering never mutates or loses stops", () => {
  const stops = [lead(1, { lat: 1, lng: 1 }), lead(2, { lat: 2, lng: 2 })];
  const order = orderNearestNeighbor({ lat: 0, lng: 0 }, stops);
  assert.equal(order.length, 2);
  assert.equal(stops.length, 2);
});

function numbered(n) {
  return numberStops(Array.from({ length: n }, (_, i) => lead(i + 1)));
}

test("twenty stops split into two links that join up", () => {
  const links = mapsLinks(numbered(20), 9);
  assert.equal(links.length, 2);
  assert.deepEqual(links[0].stops, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  assert.equal(links[0].from, null);
  assert.equal(links[1].from, 10);
  assert.deepEqual(links[1].stops, [11, 12, 13, 14, 15, 16, 17, 18, 19, 20]);
});

test("no link carries more than the waypoint limit", () => {
  for (const n of [1, 9, 10, 11, 19, 20, 21, 35]) {
    const links = mapsLinks(numbered(n), 9);
    const covered = links.flatMap((l) => l.stops);
    assert.deepEqual(covered, Array.from({ length: n }, (_, i) => i + 1), `n=${n}`);
    for (const l of links) {
      const wp = new URL(l.url).searchParams.get("waypoints");
      const count = wp ? wp.split("|").length : 0;
      assert.ok(count <= 9, `n=${n} link has ${count} waypoints`);
    }
  }
});

test("a smaller limit makes more links", () => {
  assert.equal(mapsLinks(numbered(20), 3).length, 5);
  assert.equal(mapsLinks([], 9).length, 0);
});

test("the first link has no origin, so Maps starts from the phone", () => {
  const [first, second] = mapsLinks(numbered(12), 9);
  const p1 = new URL(first.url).searchParams;
  assert.equal(p1.get("origin"), null);
  assert.equal(p1.get("api"), "1");
  assert.equal(p1.get("destination_place_id"), "pid10");
  const p2 = new URL(second.url).searchParams;
  assert.equal(p2.get("origin_place_id"), "pid10");
  assert.equal(p2.get("destination_place_id"), "pid12");
  assert.equal(p2.get("waypoint_place_ids"), "pid11");
});

test("a one-stop leg has a destination and no waypoints", () => {
  const url = directionsUrl(null, [lead(1)]);
  const p = new URL(url).searchParams;
  assert.equal(p.get("waypoints"), null);
  assert.equal(p.get("destination"), "1 Fry Rd, Katy, TX 77449, USA");
});

test("CSV has the stop columns and no links or start point", () => {
  const stops = numberStops([
    lead(1, { name: 'Fix, "It" Fast', phone: "(281) 555-0100", score: 81,
      flags: [{ code: "pos", label: "Square on site" }], owner: { name: "Ana Ruiz" } }),
    lead(2, { last_outcome: "come_back", callback_on: "2026-12-12" }),
  ]);
  const csv = routeCsv(stops);
  const lines = csv.trim().split("\r\n");
  assert.equal(lines[0], "Stop,Shop,Address,Phone,Score,Flags,Owner,Status,Come back on");
  assert.equal(lines[1], '1,"Fix, ""It"" Fast","1 Fry Rd, Katy, TX 77449, USA",(281) 555-0100,81,Square on site,Ana Ruiz,New,');
  assert.match(lines[2], /,Come back,2026-12-12$/);
  assert.doesNotMatch(csv, /google\.com|maps|lat|lng/i);
});

test("visit status reads off the last outcome", () => {
  assert.equal(visitStatus(lead(1)), "new");
  assert.equal(visitStatus(lead(1, { last_outcome: "statement_received", status: "worked" })), "statement_received");
  assert.equal(visitStatus(lead(1, { last_outcome: "dnc", status: "dnc" })), "dnc");
  assert.equal(visitStatus(lead(1, { last_outcome: "voicemail" })), "new");
});
