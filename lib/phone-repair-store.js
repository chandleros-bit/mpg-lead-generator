// lib/phone-repair-store.js
// The Supabase side of the phone repair route and the monthly sweep: the
// `store` objects lib/route-day.js and lib/phone-repair-refresh.js are written
// against. Kept apart from those files so they stay testable without a
// database.
import { select, selectAll, insertIgnore, rpc } from "./db.js";
import { ROUTE_COLUMNS, ROUTE_VERTICAL } from "./route-day.js";
import { monthOf } from "./phone-repair-refresh.js";

export const REFRESH_JOB = "phone_repair_refresh";

const day = (d) => encodeURIComponent(d);

export function routeStore(db) {
  return {
    loadDay: async (today) => (await select(db, "route_days", `select=*&day=eq.${day(today)}`))[0] || null,
    lastDay: async (today) =>
      (await select(db, "route_days", `select=day,zone,zone_index&day=lt.${day(today)}&order=day.desc&limit=1`))[0] || null,
    loadLeads: () => selectAll(db, "leads",
      `select=${ROUTE_COLUMNS}&vertical=eq.${ROUTE_VERTICAL}&status=neq.dnc&order=id.asc`),
    saveDay: (plan) => insertIgnore(db, "route_days", [plan], "day"),
    leadsByIds: (ids) => (ids.length
      ? select(db, "leads", `select=${ROUTE_COLUMNS}&id=in.(${ids.join(",")})`)
      : Promise.resolve([])),
  };
}

// Everything the sweep re-scores reads back from these columns.
const SWEEP_COLUMNS = [
  "id", "place_id", "name", "address", "phone", "website", "rating", "review_count",
  "score", "status", "hours", "zip", "lat", "lng", "processor", "financing", "owner",
  "source", "flags", "first_seen_at",
].join(",");

export function refreshStore(db) {
  return {
    loadLeads: () => selectAll(db, "leads", `select=${SWEEP_COLUMNS}&vertical=eq.${ROUTE_VERTICAL}&order=id.asc`),
    loadExcluded: async () =>
      (await selectAll(db, "excluded_places", `select=place_id&vertical=eq.${ROUTE_VERTICAL}&order=place_id.asc`))
        .map((r) => r.place_id),
    // The seed month is the month the first shop was stored.
    seedMonth: async () => {
      const [first] = await select(db, "leads",
        `select=first_seen_at&vertical=eq.${ROUTE_VERTICAL}&order=first_seen_at.asc&limit=1`);
      return first ? monthOf(first.first_seen_at) : null;
    },
    // save_run upserts by place_id and keeps each lead's status, notes and
    // first-seen date; see supabase/schema.sql.
    saveLeads: async (rows) => {
      for (let i = 0; i < rows.length; i += 200) {
        await rpc(db, "save_run", {
          p_run: { vertical: ROUTE_VERTICAL, city: "Territory", state: "TX", miles: null },
          p_leads: rows.slice(i, i + 200),
        });
      }
    },
    saveExcluded: (rows) => insertIgnore(db, "excluded_places", rows, "place_id"),
    markDone: (month, detail = null) => insertIgnore(db, "jobs", [{ job: REFRESH_JOB, period: month, detail }], "job,period"),
    isDone: async (month) =>
      (await select(db, "jobs", `select=period&job=eq.${REFRESH_JOB}&period=eq.${encodeURIComponent(month)}`)).length > 0,
  };
}
