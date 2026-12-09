import { test } from "node:test";
import assert from "node:assert/strict";
import { addDays, defaultComeBack, linkLabel, statusFromOutcome, visitedCount, STATUS_LABELS, VISIT_BUTTONS, STATUS_AFTER } from "../public/route-view.js";
import { OUTCOMES } from "../lib/desk.js";
import { mapsLinks } from "../lib/route.js";

test("dates move by the calendar", () => {
  assert.equal(addDays("2026-12-29", 7), "2027-01-05");
  assert.equal(addDays("2028-02-28", 1), "2028-02-29");
});

test("a come-back defaults to a week out, never on a weekend", () => {
  assert.equal(defaultComeBack("2026-12-09"), "2026-12-16"); // Wed to Wed
  assert.equal(defaultComeBack("2026-12-12"), "2026-12-21"); // Sat lands Sat, moves to Mon
  assert.equal(defaultComeBack("2026-12-13"), "2026-12-21"); // Sun lands Sun, moves to Mon
});

test("link buttons name the stops they drive to", () => {
  const stops = Array.from({ length: 20 }, (_, i) => ({ stop: i + 1, address: `${i} Main`, place_id: `P${i}` }));
  assert.deepEqual(mapsLinks(stops, 9).map(linkLabel), ["Stops 1 to 10", "Stops 11 to 20"]);
  assert.deepEqual(mapsLinks(stops.slice(0, 11), 9).map(linkLabel), ["Stops 1 to 10", "Stop 11"]);
});

test("every visit button is a known outcome whose status matches the server", () => {
  for (const o of VISIT_BUTTONS) {
    assert.ok(OUTCOMES[o], o);
    assert.equal(STATUS_AFTER[o], OUTCOMES[o].status, o);
    assert.equal(statusFromOutcome(o), o);
    assert.ok(STATUS_LABELS[o]);
  }
  assert.equal(statusFromOutcome("voicemail"), "new");
});

test("visited count", () => {
  assert.equal(visitedCount([{ status: "new" }, { status: "talked" }, { status: "come_back" }]), 2);
  assert.equal(visitedCount(undefined), 0);
});

test("no em dashes in route labels", () => {
  for (const v of Object.values(STATUS_LABELS)) assert.doesNotMatch(v, /—/);
});
