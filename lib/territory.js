// lib/territory.js
// The walk-in territory: which ZIP a shop is in, which zone that ZIP belongs
// to, and which zone a weekday's route covers. Pure, no I/O. The zones and
// ZIPs themselves live in config.json under phone_repair, so they can be
// edited without touching code.

// The five-digit ZIP out of a Google formatted address
// ("6037 Fry Rd Ste 144, Katy, TX 77449, USA"). The last match wins, so a
// street number that happens to be five digits is never taken for the ZIP.
export function zipFromAddress(address) {
  const hits = String(address || "").match(/\b\d{5}(?=(?:-\d{4})?\b)/g);
  return hits ? hits[hits.length - 1] : null;
}

export function zoneForZip(zip, zones) {
  if (!zip) return null;
  return (zones || []).find((z) => (z.zips || []).includes(zip)) || null;
}

export function inTerritory(zip, zips) {
  return !!zip && (zips || []).includes(zip);
}

// Monday to Friday for an ISO date. Read as a calendar date, not an instant,
// so the answer does not depend on the server's time zone.
export function isWeekday(dayIso) {
  const [y, m, d] = String(dayIso).split("-").map(Number);
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return dow >= 1 && dow <= 5;
}

// Which zone a day's route covers.
//
// The rotation pointer is the last stored route day. A day that already has
// a route keeps its zone, so building twice on one morning returns the same
// list. Otherwise the zone is the one after the last route's, wrapping at the
// end of the list. With no route on record the rotation starts at the first
// zone.
export function zoneIndexFor(today, lastDay, zoneCount) {
  if (!zoneCount) return null;
  if (!lastDay) return 0;
  if (lastDay.day === today) return lastDay.zone_index % zoneCount;
  return (Number(lastDay.zone_index) + 1) % zoneCount;
}
