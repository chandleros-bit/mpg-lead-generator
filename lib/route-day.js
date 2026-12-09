// lib/route-day.js
// One weekday's walk-in route, end to end: pick the zone, pick and order the
// stops, store the day, and turn the stored day back into what the page and
// the CSV show. Storage comes in through `store`, so the whole thing runs in
// tests against a fake; api/route.js and api/cron.js pass the Supabase one.
//
// The start point is passed in by the caller and used only to choose the
// first stop. Nothing here returns it, stores it or logs it.
import { isWeekday, zoneIndexFor } from "./territory.js";
import {
  selectStops, orderNearestNeighbor, numberStops, mapsLinks, visitStatus,
} from "./route.js";

export const ROUTE_VERTICAL = "phone_repair";

// The columns a route row needs. No outreach copy: the script is shown once
// for the whole route.
export const ROUTE_COLUMNS = [
  "id", "place_id", "name", "address", "phone", "score", "bucket", "flags",
  "owner", "status", "last_outcome", "callback_on", "zip", "lat", "lng", "notes",
].join(",");

// The start point from the environment, or null. Read here so no other file
// needs to know the variable names.
export function startFromEnv(env = process.env) {
  const lat = Number(env.ROUTE_START_LAT);
  const lng = Number(env.ROUTE_START_LNG);
  if (!env.ROUTE_START_LAT || !env.ROUTE_START_LNG || !Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  return { lat, lng };
}

// The day's plan, before it is stored: which zone, and which leads in which
// order. Null on a weekend.
export function composeRoute({ leads, lastDay, today, pr, start }) {
  if (!isWeekday(today)) return null;
  const zones = pr.zones || [];
  const idx = zoneIndexFor(today, lastDay, zones.length);
  if (idx == null) return null;
  const zone = zones[idx];
  const r = pr.route || {};
  const stops = selectStops(leads, { zips: zone.zips, today, count: r.stops ?? 20 });
  const ordered = orderNearestNeighbor(start, stops);
  return { day: today, zone: zone.id, zone_index: idx, lead_ids: ordered.map((l) => l.id) };
}

// Today's stored route, building it first if this is the first ask of a
// weekday. Two requests racing on the first open both compose the same plan
// from the same rows, and the second insert is ignored, so the day keeps one.
export async function ensureRouteDay(store, { today, pr, start }) {
  const existing = await store.loadDay(today);
  if (existing) return existing;
  if (!isWeekday(today)) return null;
  const [leads, lastDay] = await Promise.all([store.loadLeads(), store.lastDay(today)]);
  const plan = composeRoute({ leads, lastDay, today, pr, start });
  if (!plan) return null;
  await store.saveDay(plan);
  return (await store.loadDay(today)) || plan;
}

// The stored day as the page shows it. Leads come back in stored drive order;
// a lead deleted since is skipped rather than leaving a hole in the numbers.
export function routeView(day, leads, pr) {
  if (!day) return { day: null, zone: null, stops: [], links: [] };
  const zone = (pr.zones || []).find((z) => z.id === day.zone) || { id: day.zone, label: day.zone };
  const byId = new Map(leads.map((l) => [l.id, l]));
  const ordered = (day.lead_ids || []).map((id) => byId.get(id)).filter(Boolean);
  const stops = numberStops(ordered).map((l) => ({
    id: l.id,
    stop: l.stop,
    place_id: l.place_id,
    name: l.name,
    address: l.address,
    phone: l.phone,
    score: l.score,
    bucket: l.bucket,
    flags: l.flags || [],
    owner: l.owner || null,
    status: visitStatus(l),
    callback_on: l.callback_on || null,
    notes: l.notes || "",
  }));
  const links = mapsLinks(stops, (pr.route && pr.route.waypoints_per_link) ?? 9);
  return { day: day.day, zone: { id: zone.id, label: zone.label }, stops, links };
}
