// api/route.js: Today's Route for walk-in verticals. Vercel serves this at
// /api/route.
//
//   GET                today's route: zone, numbered stops, Maps links, script
//   GET ?format=csv    the same stops as a CSV download
//   POST owner         set the owner's name by hand when no permit named one
//
// Visit outcomes go through /api/desk like every other outcome, so the daily
// counter and the tracker export see them.
//
// The start point (ROUTE_START_LAT / ROUTE_START_LNG) only chooses the first
// stop. It is in no response, link, CSV or log line this file produces.
//
// Named GET/POST exports, never a default export: see api/leads.js.
import { loadConfig } from "../lib/config.js";
import { dbConfig, select, update, DbUnreachable } from "../lib/db.js";
import { DEFAULT_TIMEZONE, dayIn } from "../lib/desk.js";
import { ensureRouteDay, routeView, startFromEnv, composeRoute } from "../lib/route-day.js";
import { routeStore } from "../lib/phone-repair-store.js";
import { routeCsv } from "../lib/route.js";
import { walkInScript, WALK_IN_NOTE } from "../lib/campaigns.js";
import { demoRouteLeads } from "../lib/demo-route.js";

function json(obj, status = 200) {
  return new Response(JSON.stringify(obj), { status, headers: { "content-type": "application/json" } });
}

function csv(view) {
  return new Response(routeCsv(view.stops), {
    status: 200,
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="route-${view.day || "today"}.csv"`,
      "cache-control": "no-store",
    },
  });
}

function script(cfg) {
  return { text: walkInScript(cfg.personal, { city: "Katy", state: "TX" }), note: WALK_IN_NOTE };
}

// The demo route: the made-up shops, the first zone, no start point. Shown on
// any day of the week so the page can be looked at on a weekend.
function demoView(cfg, today) {
  const pr = cfg.phoneRepair;
  const leads = demoRouteLeads();
  const monday = "2026-12-07";
  const plan = composeRoute({ leads, lastDay: null, today: monday, pr, start: null });
  return { ...routeView({ ...plan, day: today }, leads, pr), demo: true };
}

export async function GET(req) {
  const cfg = loadConfig();
  const url = new URL(req.url);
  const tz = (cfg.desk && cfg.desk.timezone) || DEFAULT_TIMEZONE;
  const today = dayIn(tz);
  const wantCsv = url.searchParams.get("format") === "csv";
  if (!cfg.phoneRepair) return json({ error: "No walk-in territory is configured." }, 404);

  if (url.searchParams.get("demo") === "1") {
    const view = demoView(cfg, today);
    return wantCsv ? csv(view) : json({ ...view, script: script(cfg) });
  }

  const provided = req.headers.get("x-app-passphrase") || "";
  if (!cfg.passphrase || provided !== cfg.passphrase) return json({ error: "Invalid or missing passphrase." }, 401);
  const db = dbConfig();
  if (!db) return json({ configured: false, error: "Saving is not set up yet." }, 503);

  try {
    const store = routeStore(db);
    const day = await ensureRouteDay(store, { today, pr: cfg.phoneRepair, start: startFromEnv() });
    const leads = day ? await store.leadsByIds(day.lead_ids || []) : [];
    const view = routeView(day, leads, cfg.phoneRepair);
    if (wantCsv) return csv(view);
    return json({ ...view, today, weekend: !day, script: script(cfg) });
  } catch (e) {
    if (e instanceof DbUnreachable) {
      return json({ configured: true, reachable: false, error: "The database is not responding. It may be paused." }, 503);
    }
    return json({ error: e.message }, 502);
  }
}

// The owner's name, typed by the rep after asking at the counter. Kept beside
// whatever the permit said (the company name), and marked as entered by hand.
export function ownerPatch(existing, name) {
  const clean = String(name || "").replace(/\s+/g, " ").trim().slice(0, 120);
  if (!clean) return { ...(existing || {}), name: null, title: null, source: (existing && existing.source) || null };
  return { ...(existing || {}), name: clean, title: "Owner", source: "manual" };
}

export async function POST(req) {
  const cfg = loadConfig();
  const provided = req.headers.get("x-app-passphrase") || "";
  if (!cfg.passphrase || provided !== cfg.passphrase) return json({ error: "Invalid or missing passphrase." }, 401);
  const db = dbConfig();
  if (!db) return json({ configured: false, error: "Saving is not set up yet." }, 503);

  let body;
  try { body = await req.json(); } catch { return json({ error: "Body must be JSON." }, 400); }
  const leadId = Number(body && body.lead_id);
  if (!Number.isInteger(leadId) || leadId <= 0) return json({ error: "Bad lead id." }, 400);
  if (body.action !== "owner") return json({ error: "Unknown action." }, 400);

  try {
    const [lead] = await select(db, "leads", `select=id,owner&id=eq.${leadId}`);
    if (!lead) return json({ error: "Lead not found." }, 404);
    const [saved] = await update(db, "leads", `id=eq.${leadId}&select=id,owner`, { owner: ownerPatch(lead.owner, body.name) });
    return json({ lead: saved || null });
  } catch (e) {
    if (e instanceof DbUnreachable) {
      return json({ configured: true, reachable: false, error: "The database is not responding. It may be paused." }, 503);
    }
    return json({ error: e.message }, 502);
  }
}
