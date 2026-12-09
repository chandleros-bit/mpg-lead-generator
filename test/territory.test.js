import { test } from "node:test";
import assert from "node:assert/strict";
import { zipFromAddress, zoneForZip, inTerritory, isWeekday, zoneIndexFor } from "../lib/territory.js";
import { loadConfig } from "../lib/config.js";

const ZONES = loadConfig().phoneRepair.zones;

test("ZIP comes off the end of a Google address, never the street number", () => {
  assert.equal(zipFromAddress("6037 Fry Rd Ste 144, Katy, TX 77449, USA"), "77449");
  assert.equal(zipFromAddress("12345 Westheimer Rd, Houston, TX 77082, USA"), "77082");
  assert.equal(zipFromAddress("1 Main St, Katy, TX 77494-1234"), "77494");
  assert.equal(zipFromAddress("no zip here"), null);
});

test("every configured ZIP belongs to exactly one zone", () => {
  const zips = loadConfig().phoneRepair.zips;
  assert.equal(zips.length, 12);
  for (const z of zips) {
    assert.equal(ZONES.filter((zone) => zone.zips.includes(z)).length, 1, z);
  }
});

test("zone lookup by ZIP", () => {
  assert.equal(zoneForZip("77094", ZONES).id, "energy_corridor");
  assert.equal(zoneForZip("77083", ZONES).id, "alief");
  assert.equal(zoneForZip("77001", ZONES), null);
  assert.equal(inTerritory("77450", loadConfig().phoneRepair.zips), true);
  assert.equal(inTerritory("77001", loadConfig().phoneRepair.zips), false);
});

test("weekdays are read as calendar dates", () => {
  assert.equal(isWeekday("2026-12-07"), true);  // Monday
  assert.equal(isWeekday("2026-12-11"), true);  // Friday
  assert.equal(isWeekday("2026-12-12"), false); // Saturday
  assert.equal(isWeekday("2026-12-13"), false); // Sunday
});

test("rotation starts at the first zone", () => {
  assert.equal(zoneIndexFor("2026-12-07", null, 4), 0);
});

test("rotation moves one zone per route day", () => {
  assert.equal(zoneIndexFor("2026-12-08", { day: "2026-12-07", zone_index: 0 }, 4), 1);
  assert.equal(zoneIndexFor("2026-12-09", { day: "2026-12-08", zone_index: 1 }, 4), 2);
});

test("rotation wraps from the last zone back to the first", () => {
  assert.equal(zoneIndexFor("2026-12-11", { day: "2026-12-10", zone_index: 3 }, 4), 0);
  // Friday's route was zone 2; Monday is the next one.
  assert.equal(zoneIndexFor("2026-12-14", { day: "2026-12-11", zone_index: 2 }, 4), 3);
});

test("building twice on the same day keeps that day's zone", () => {
  assert.equal(zoneIndexFor("2026-12-09", { day: "2026-12-09", zone_index: 2 }, 4), 2);
});

test("a pointer past a shortened zone list still lands on a real zone", () => {
  assert.equal(zoneIndexFor("2026-12-09", { day: "2026-12-08", zone_index: 5 }, 4), 2);
  assert.equal(zoneIndexFor("2026-12-09", null, 0), null);
});
