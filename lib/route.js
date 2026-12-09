// lib/route.js
// Today's walk-in route: which shops make the list, the order to drive them,
// the Google Maps links, and the CSV. Pure, no I/O.
//
// The start point (ROUTE_START_LAT / ROUTE_START_LNG) is used for one thing:
// picking the first stop. It never appears in anything this file returns.
// The Maps links carry no origin, so Google starts the first leg from wherever
// the phone is, and the CSV carries no links at all.

import { STATUS_LABELS } from "../public/route-view.js";

const EARTH_KM = 6371;

export function haversineKm(a, b) {
  const rad = (d) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 +
    Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_KM * Math.asin(Math.sqrt(h));
}

function hasPoint(l) {
  return Number.isFinite(Number(l.lat)) && Number.isFinite(Number(l.lng)) &&
    l.lat !== null && l.lng !== null;
}

// A shop that has never been visited.
export function isNewVisit(lead) {
  return lead.status === "to_call" && !lead.last_outcome;
}

// A come-back whose date has arrived.
export function isComeBackDue(lead, today) {
  return lead.status === "to_call" && lead.last_outcome === "come_back" &&
    !!lead.callback_on && lead.callback_on <= today;
}

// The day's stops before ordering: shops in the zone's ZIPs that are new or
// due a come-back, best score first, capped at the configured count.
export function selectStops(leads, { zips, today, count = 20 }) {
  const zipSet = new Set(zips || []);
  return (leads || [])
    .filter((l) => l.status !== "dnc" && zipSet.has(l.zip))
    .filter((l) => !(l.flags || []).some((f) => f.code === "closed"))
    .filter((l) => isNewVisit(l) || isComeBackDue(l, today))
    .sort((a, b) => (b.score || 0) - (a.score || 0) || String(a.id).localeCompare(String(b.id)))
    .slice(0, count);
}

// Nearest neighbor from the start: always drive to the closest shop not yet
// visited. Not an optimal tour, but on twenty stops inside one zone it is
// close, and it is predictable. Shops without coordinates cannot be placed,
// so they go at the end in score order rather than being dropped.
export function orderNearestNeighbor(start, stops) {
  const placed = stops.filter(hasPoint).map((s) => ({ ...s, lat: Number(s.lat), lng: Number(s.lng) }));
  const unplaced = stops.filter((s) => !hasPoint(s));
  const out = [];
  let here = start && hasPoint(start) ? { lat: Number(start.lat), lng: Number(start.lng) } : null;
  while (placed.length) {
    let best = 0;
    if (here) {
      let bestKm = Infinity;
      placed.forEach((s, i) => {
        const km = haversineKm(here, s);
        if (km < bestKm) { bestKm = km; best = i; }
      });
    }
    const [next] = placed.splice(best, 1);
    out.push(next);
    here = next;
  }
  return out.concat(unplaced);
}

// The Maps URL for one leg of the route. Google's Maps URLs take an origin,
// a destination and up to nine waypoints. Each stop is named by its address
// and pinned by its Google place id, so the pin lands on the business rather
// than the curb. An empty origin means "start where I am".
export function directionsUrl(origin, stops) {
  if (!stops.length) return null;
  const dest = stops[stops.length - 1];
  const via = stops.slice(0, -1);
  const p = new URLSearchParams({ api: "1", travelmode: "driving" });
  if (origin) {
    p.set("origin", origin.address || "");
    if (origin.place_id) p.set("origin_place_id", origin.place_id);
  }
  p.set("destination", dest.address || "");
  if (dest.place_id) p.set("destination_place_id", dest.place_id);
  if (via.length) {
    p.set("waypoints", via.map((s) => s.address || "").join("|"));
    if (via.every((s) => s.place_id)) p.set("waypoint_place_ids", via.map((s) => s.place_id).join("|"));
  }
  return `https://www.google.com/maps/dir/?${p.toString()}`;
}

// Split the ordered route into links that fit the waypoint limit. The first
// link has no origin, so it holds the limit plus its destination. Every later
// link starts at the previous link's last stop, so the legs join up and no
// shop is skipped or repeated as a destination.
export function mapsLinks(stops, waypointsPerLink = 9) {
  const per = Math.max(1, Math.floor(waypointsPerLink));
  const links = [];
  let i = 0;
  let origin = null;
  while (i < stops.length) {
    const take = per + 1;
    const leg = stops.slice(i, i + take);
    links.push({
      from: origin ? origin.stop : null,
      to: leg[leg.length - 1].stop,
      stops: leg.map((s) => s.stop),
      url: directionsUrl(origin, leg),
    });
    origin = leg[leg.length - 1];
    i += take;
  }
  return links;
}

// Number the stops in drive order.
export function numberStops(ordered) {
  return ordered.map((s, i) => ({ ...s, stop: i + 1 }));
}

// The labels live with the page, which shows them; see public/route-view.js.
export { STATUS_LABELS };

// The visit status a route row shows, from the lead's last outcome.
export function visitStatus(lead) {
  if (lead.status === "dnc") return "dnc";
  if (!lead.last_outcome) return "new";
  return STATUS_LABELS[lead.last_outcome] ? lead.last_outcome : "new";
}

function csvCell(v) {
  const s = String(v == null ? "" : v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

const CSV_COLUMNS = ["Stop", "Shop", "Address", "Phone", "Score", "Flags", "Owner", "Status", "Come back on"];

// The route as CSV. Stops only: no start point and no Maps links.
export function routeCsv(stops) {
  const rows = stops.map((s) => [
    s.stop,
    s.name,
    s.address,
    s.phone,
    s.score,
    (s.flags || []).map((f) => f.label || f).join("; "),
    (s.owner && s.owner.name) || "",
    STATUS_LABELS[visitStatus(s)],
    s.callback_on || "",
  ]);
  return [CSV_COLUMNS, ...rows].map((r) => r.map(csvCell).join(",")).join("\r\n") + "\r\n";
}
