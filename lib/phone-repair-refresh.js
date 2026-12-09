// lib/phone-repair-refresh.js
// The monthly territory sweep for phone repair. Every query runs for every
// configured ZIP; new place ids are looked up, filtered, scanned, matched to a
// sales tax permit, scored and saved. Shops already stored are not looked up
// again, except the top few by score, whose review counts would otherwise go
// stale.
//
// Every outside call comes in through `deps`, so the whole sweep runs in tests
// against fakes. The command line (scripts/phone-repair.js) and the monthly
// cron (api/cron.js) wire in the real ones.
//
// It is built to be interrupted. Unknown shops are worked in small batches,
// and the sweep stops starting new work at the deadline. Whatever was finished
// is saved; whatever was not is still unknown next time, and is picked up by
// the next run. `complete` says whether this run got through everything.
import { classifyChain, dedupeShops, phoneRepairFlags } from "./phone-repair.js";
import { inTerritory, zipFromAddress } from "./territory.js";
import { scoreBusiness } from "./scoring.js";
import { generateCampaign } from "./campaigns.js";
import { getVertical } from "./verticals/index.js";
import { business } from "./models.js";
import { mapWithBudget } from "./http.js";

export const VERTICAL = "phone_repair";

// "2026-12" for an ISO date or timestamp.
export function monthOf(iso) {
  return String(iso || "").slice(0, 7);
}

// New this month: first seen in the latest refresh's month. The month of the
// very first sweep is the seed, when everything is first seen, so nothing is
// new then.
export function isNewThisMonth(firstSeenAt, currentMonth, seedMonth) {
  return !!firstSeenAt && monthOf(firstSeenAt) === currentMonth && currentMonth !== seedMonth;
}

// A stored lead row back into the business shape scoring reads.
export function businessFromRow(r) {
  return business({
    place_id: r.place_id, name: r.name, category: VERTICAL, address: r.address,
    phone: r.phone, website: r.website, rating: r.rating == null ? null : Number(r.rating),
    review_count: r.review_count ?? 0,
    hours: r.hours, zip: r.zip || zipFromAddress(r.address), lat: r.lat, lng: r.lng,
    business_status: (r.flags || []).some((f) => f.code === "closed") ? "CLOSED_PERMANENTLY" : "OPERATIONAL",
    processor: r.processor || [], financing: r.financing || [], owner: r.owner,
    source: r.source || "territory_sweep",
    chain_check: ((r.flags || []).find((f) => f.code === "chain_check") || {}).brand || null,
  });
}

// The columns save_run writes for one scored shop.
// "Katy" out of "6037 Fry Rd Ste 144, Katy, TX 77449, USA", for the copy.
export function cityFrom(address) {
  const parts = String(address || "").split(",").map((x) => x.trim());
  const i = parts.findIndex((x) => /^[A-Z]{2}\s+\d{5}/.test(x));
  return i > 0 ? parts[i - 1] : "Katy";
}

export function leadRow(b, lead, personal) {
  const camp = generateCampaign(lead, personal, { city: cityFrom(b.address), state: "TX" });
  const flags = phoneRepairFlags(b).map((f) => (f.code === "chain_check" ? { ...f, brand: b.chain_check } : f));
  // A stored shop Google now lists as closed for good stays on file but off
  // the route.
  if (b.business_status === "CLOSED_PERMANENTLY") flags.push({ code: "closed", label: "Closed, per Google" });
  return {
    place_id: b.place_id,
    vertical: VERTICAL,
    name: b.name,
    address: b.address || null,
    phone: b.phone || null,
    website: b.website || null,
    rating: b.rating,
    review_count: b.review_count ?? 0,
    score: lead.score,
    bucket: lead.bucket,
    track: lead.track,
    confidence: lead.confidence,
    why: lead.why,
    signals: lead.signals,
    processor: b.processor || [],
    financing: b.financing || [],
    owner: b.owner || null,
    decision_makers: getVertical(VERTICAL).decision_makers,
    campaign: camp,
    hours: b.hours || null,
    source: b.source || "territory_sweep",
    market_city: null,
    market_state: "TX",
    zip: b.zip || null,
    lat: b.lat ?? null,
    lng: b.lng ?? null,
    flags,
  };
}

function exclusion(b, reason) {
  return { place_id: b.place_id, vertical: VERTICAL, name: b.name || null, address: b.address || null, reason };
}

// Why a looked-up listing is not a lead, or null when it is one.
export function screen(b, pr) {
  if (!b) return "listing removed";
  if (b.business_status === "CLOSED_PERMANENTLY") return "closed";
  const zip = b.zip || zipFromAddress(b.address);
  if (!inTerritory(zip, pr.zips)) return "outside territory";
  if (b.primary_type && (pr.reject_types || []).includes(b.primary_type)) return `not a repair shop (${b.primary_type})`;
  const chain = classifyChain(b, pr.chains);
  if (chain.action === "exclude") return `chain: ${chain.brand}`;
  return null;
}

export async function runRefresh(cfg, deps) {
  const pr = cfg.phoneRepair;
  const r = pr.refresh || {};
  const {
    store, searchIds, details, scanSite, lookupOwner,
    now = new Date(), deadline = Infinity, log = () => {},
  } = deps;
  const concurrency = r.concurrency ?? 4;
  const batchSize = 12;
  const pack = getVertical(VERTICAL);
  const icp = new Set([VERTICAL]);
  const currentMonth = monthOf(now.toISOString());

  const [knownRows, excludedIds, seedMonthStored] = await Promise.all([
    store.loadLeads(), store.loadExcluded(), store.seedMonth(),
  ]);
  const seedMonth = seedMonthStored || currentMonth;
  const known = new Map(knownRows.map((row) => [row.place_id, row]));
  const excluded = new Set(excludedIds);

  // 1. Search. Free with an ids-only mask, so it always runs in full.
  const jobs = [];
  for (const zip of pr.zips) for (const q of pack.search.text_queries) jobs.push(`${q} near ${zip}`);
  let failed = 0;
  let lastErr = null;
  const found = new Set();
  await mapWithBudget(jobs, async (textQuery) => {
    try {
      for (const id of await searchIds(textQuery)) found.add(id);
    } catch (e) {
      failed++;
      lastErr = e;
    }
  }, { concurrency: r.search_concurrency ?? 8 });
  if (failed === jobs.length) throw new Error(`Every territory search failed: ${lastErr && lastErr.message}`);
  log(`searched ${jobs.length} queries, ${found.size} listings`);

  // 2. Look up, screen and dedupe unknown listings, in batches.
  const unknown = [...found].filter((id) => !known.has(id) && !excluded.has(id));
  const accepted = [];
  const newExclusions = [];
  let done = 0;
  let failedLookups = 0;
  for (let i = 0; i < unknown.length; i += batchSize) {
    if (Date.now() >= deadline) break;
    const batch = unknown.slice(i, i + batchSize);
    const looked = await mapWithBudget(batch, (id) => details(id).then(
      (b) => ({ id, b }),
      (e) => ({ id, error: e }),
    ), { concurrency });
    const candidates = [];
    for (const res of looked) {
      if (!res || res.error) { failedLookups++; continue; } // still unknown, so retried next run
      const reason = screen(res.b, pr);
      if (reason) { newExclusions.push(exclusion(res.b || { place_id: res.id }, reason)); continue; }
      const chain = classifyChain(res.b, pr.chains);
      if (chain.action === "check") res.b.chain_check = chain.brand;
      candidates.push(res.b);
    }
    const { fresh, duplicates } = dedupeShops([...known.values(), ...accepted], candidates);
    for (const d of duplicates) newExclusions.push(exclusion(d.business, `duplicate of ${d.of}`));

    // Site scan and permit lookup, once per new shop. A shop the deadline
    // cut off before its scan is not saved: saved shops are never scanned
    // again, so it waits for the next run rather than going in half done.
    const scanned = await mapWithBudget(fresh, async (b) => {
      if (b.website) {
        const found = await scanSite(b.website, pack).catch(() => null);
        if (found) Object.assign(b, found);
      }
      b.owner = await lookupOwner(b).catch(() => null);
      return true;
    }, { concurrency, deadline });
    const finished = fresh.filter((_, k) => scanned[k]);
    accepted.push(...finished);
    if (finished.length < fresh.length) break;
    done += batch.length;
  }
  log(`looked up ${done} of ${unknown.length} new listings: ${accepted.length} shops, ${newExclusions.length} excluded`);

  // 3. Refresh the top shops by score, so their review counts stay current.
  const top = [...known.values()]
    .filter((row) => row.status !== "dnc")
    .sort((a, b) => (b.score || 0) - (a.score || 0))
    .slice(0, r.redetail_top ?? 25);
  let redetailed = 0;
  let topReached = false;
  if (done >= unknown.length && Date.now() < deadline) {
    // Each entry is { b } once attempted; null means the deadline came first.
    const fresh = await mapWithBudget(top, (row) => details(row.place_id).then((b) => ({ b }), () => ({ b: null })),
      { concurrency, deadline });
    topReached = fresh.every(Boolean);
    fresh.forEach((res, idx) => {
      const b = res && res.b;
      if (!b) return;
      const row = top[idx];
      Object.assign(row, {
        name: b.name || row.name, address: b.address || row.address, phone: b.phone || row.phone,
        website: b.website || row.website, rating: b.rating, review_count: b.review_count,
        hours: b.hours || row.hours, zip: b.zip || row.zip, lat: b.lat ?? row.lat, lng: b.lng ?? row.lng,
      });
      const closed = b.business_status === "CLOSED_PERMANENTLY";
      const others = (row.flags || []).filter((f) => f.code !== "closed");
      row.flags = closed ? [...others, { code: "closed", label: "Closed, per Google" }] : others;
      redetailed++;
    });
  }

  // 4. Score everything: new shops, and every stored shop again so the
  //    new-this-month boost comes off the month after.
  const rows = [];
  const all = [
    ...accepted.map((b) => ({ b, firstSeen: now.toISOString() })),
    ...[...known.values()].map((row) => ({ b: businessFromRow(row), firstSeen: row.first_seen_at })),
  ];
  for (const { b, firstSeen } of all) {
    b.new_this_month = isNewThisMonth(firstSeen, currentMonth, seedMonth);
    const lead = scoreBusiness(b, cfg.weights, icp);
    rows.push(leadRow(b, lead, cfg.personal));
  }

  if (rows.length) await store.saveLeads(rows, { vertical: VERTICAL, city: "Territory", state: "TX" });
  if (newExclusions.length) await store.saveExcluded(newExclusions);

  const complete = done >= unknown.length && failedLookups === 0 && topReached;
  if (complete) await store.markDone(currentMonth);

  const reasons = {};
  for (const x of newExclusions) {
    const key = x.reason.startsWith("duplicate") ? "duplicate" : x.reason.startsWith("chain") ? "chain" : x.reason;
    reasons[key] = (reasons[key] || 0) + 1;
  }
  return {
    complete, month: currentMonth, searched: jobs.length, listings: found.size,
    unknown: unknown.length, lookedUp: done, failedLookups, added: accepted.length, excluded: reasons,
    redetailed, saved: rows.length,
  };
}
