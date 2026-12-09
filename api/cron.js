// api/cron.js: scheduled work. Vercel Cron calls this with
// "Authorization: Bearer $CRON_SECRET"; see the crons in vercel.json.
//
//   ?job=route     build today's walk-in route (weekdays, before the day starts)
//   ?job=refresh   the monthly phone repair sweep
//
// The route is also built on the first open of the day, so a missed run costs
// nothing. The sweep is scheduled on several days at the start of each month;
// each run picks up where the last stopped, and once a month is finished the
// rest of that month's runs do nothing.
//
// Named GET export, never a default export: see api/leads.js.
import { loadConfig } from "../lib/config.js";
import { dbConfig } from "../lib/db.js";
import { DEFAULT_TIMEZONE, dayIn } from "../lib/desk.js";
import { ensureRouteDay, startFromEnv } from "../lib/route-day.js";
import { routeStore, refreshStore } from "../lib/phone-repair-store.js";
import { runRefresh, monthOf } from "../lib/phone-repair-refresh.js";
import { liveDeps } from "../lib/phone-repair-live.js";

function json(obj, status = 200) {
  return new Response(JSON.stringify(obj), { status, headers: { "content-type": "application/json" } });
}

export function authorized(req, secret = process.env.CRON_SECRET) {
  return !!secret && req.headers.get("authorization") === `Bearer ${secret}`;
}

export async function GET(req) {
  if (!authorized(req)) return json({ error: "Unauthorized." }, 401);
  const started = Date.now();
  const cfg = loadConfig();
  const db = dbConfig();
  if (!db || !cfg.phoneRepair) return json({ error: "Not configured." }, 503);
  const job = new URL(req.url).searchParams.get("job");
  const today = dayIn((cfg.desk && cfg.desk.timezone) || DEFAULT_TIMEZONE);

  try {
    if (job === "route") {
      const day = await ensureRouteDay(routeStore(db), { today, pr: cfg.phoneRepair, start: startFromEnv() });
      // The zone and the stop count only. Never the start point.
      return json({ job, day: today, zone: day ? day.zone : null, stops: day ? (day.lead_ids || []).length : 0 });
    }

    if (job === "refresh") {
      if (!cfg.apiKey) return json({ error: "GOOGLE_PLACES_API_KEY is not set." }, 503);
      const store = refreshStore(db);
      const month = monthOf(new Date().toISOString());
      if (await store.isDone(month)) return json({ job, month, skipped: "already finished this month" });
      const budget = (cfg.phoneRepair.refresh && cfg.phoneRepair.refresh.time_budget_ms) ?? 45000;
      const out = await runRefresh(cfg, liveDeps(cfg, { store, deadline: started + budget }));
      return json({ job, ...out });
    }

    return json({ error: "Unknown job." }, 400);
  } catch (e) {
    return json({ job, error: e.message }, 502);
  }
}
