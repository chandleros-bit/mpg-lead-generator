// scripts/phone-repair.js: the phone repair territory from the command line.
//
//   npm run phone-repair -- refresh     the full sweep, with no time limit.
//                                       Use it for the first (seed) sweep,
//                                       which is too big for one cron run.
//   npm run phone-repair -- route       build today's route and list it
//   npm run phone-repair -- set-start   geocode the route's start address,
//                                       read from stdin, into .env
//
// set-start keeps the address out of everything: it is read from stdin (not
// an argument, which would land in shell history), sent only to Google's
// Geocoding API, and never written or printed. Only the coordinates are kept,
// in .env, which git ignores.
//
//   npm run phone-repair -- set-start
//
// It asks for the address and finishes when you press Enter. The address is
// not echoed back, saved or logged.
import fs from "node:fs";
import { loadConfig } from "../lib/config.js";
import { dbConfig } from "../lib/db.js";
import { DEFAULT_TIMEZONE, dayIn } from "../lib/desk.js";
import { geocodeAddress } from "../lib/geocode.js";
import { runRefresh } from "../lib/phone-repair-refresh.js";
import { liveDeps } from "../lib/phone-repair-live.js";
import { refreshStore, routeStore } from "../lib/phone-repair-store.js";
import { ensureRouteDay, routeView, startFromEnv } from "../lib/route-day.js";

const ENV_FILE = ".env";

function fail(msg) {
  console.error(msg);
  process.exit(1);
}

// The first line of a stream: done at the first Enter, or at the end of the
// stream when it has none. Waiting for the end alone left an interactive run
// hanging, since Ctrl+Z does not reach node through npm on Windows.
export function readFirstLine(stream) {
  return new Promise((resolve, reject) => {
    let buf = "";
    const done = (text) => {
      stream.off("data", onData);
      stream.off("end", onEnd);
      stream.off("error", reject);
      if (stream.pause) stream.pause();
      resolve(text.trim());
    };
    const onData = (chunk) => {
      buf += chunk.toString("utf8");
      const nl = buf.indexOf("\n");
      if (nl >= 0) done(buf.slice(0, nl));
    };
    const onEnd = () => done(buf);
    stream.on("data", onData);
    stream.on("end", onEnd);
    stream.on("error", reject);
  });
}

// Set or replace KEY=value lines in an env file's text, leaving the rest alone.
export function setEnvLines(text, values) {
  const lines = String(text || "").split(/\r?\n/);
  for (const [k, v] of Object.entries(values)) {
    const i = lines.findIndex((l) => l.startsWith(`${k}=`));
    if (i >= 0) lines[i] = `${k}=${v}`;
    else {
      if (lines.length && lines[lines.length - 1] === "") lines.pop();
      lines.push(`${k}=${v}`, "");
    }
  }
  return lines.join("\n");
}

async function setStart(cfg) {
  if (!cfg.apiKey) fail("GOOGLE_PLACES_API_KEY is not set. Put it in .env first.");
  if (process.stdin.isTTY) process.stdout.write("Start address, then Enter (only its coordinates are kept): ");
  const address = await readFirstLine(process.stdin);
  if (!address) fail("No address on stdin.");
  let point;
  try {
    point = await geocodeAddress(cfg.apiKey, address);
  } catch (e) {
    fail(`Geocoding failed. ${e.message.split(":")[0]}.`);
  }
  if (!point) fail("Google could not find that address. Nothing was saved.");
  const [lat, lng] = point.split(",").map((n) => Number(n).toFixed(5));
  const before = fs.existsSync(ENV_FILE) ? fs.readFileSync(ENV_FILE, "utf8") : "";
  fs.writeFileSync(ENV_FILE, setEnvLines(before, { ROUTE_START_LAT: lat, ROUTE_START_LNG: lng }));
  console.log("Saved the route start point to .env. Add the same two values to Vercel to use it there.");
}

async function main() {
  const cmd = process.argv[2];
  if (!["refresh", "route", "set-start"].includes(cmd)) fail("Usage: npm run phone-repair -- refresh | route | set-start");
  const cfg = loadConfig();
  if (cmd === "set-start") return setStart(cfg);

  const db = dbConfig();
  if (!db) fail("SUPABASE_URL and SUPABASE_SERVICE_KEY are not set.");

  if (cmd === "refresh") {
    if (!cfg.apiKey) fail("GOOGLE_PLACES_API_KEY is not set.");
    const store = refreshStore(db);
    const out = await runRefresh(cfg, liveDeps(cfg, { store, log: (m) => console.log(m) }));
    console.log(JSON.stringify(out, null, 2));
    return;
  }

  if (cmd === "route") {
    const today = dayIn((cfg.desk && cfg.desk.timezone) || DEFAULT_TIMEZONE);
    const store = routeStore(db);
    const day = await ensureRouteDay(store, { today, pr: cfg.phoneRepair, start: startFromEnv() });
    if (!day) return console.log(`${today}: no route on weekends.`);
    const view = routeView(day, await store.leadsByIds(day.lead_ids || []), cfg.phoneRepair);
    console.log(`${today}: ${view.zone.label}, ${view.stops.length} stops`);
    for (const s of view.stops) console.log(`${String(s.stop).padStart(2)}. ${s.name} (${s.score})`);
    return;
  }
}

if (process.argv[1] && process.argv[1].endsWith("phone-repair.js")) {
  main().catch((e) => fail(e.message));
}
