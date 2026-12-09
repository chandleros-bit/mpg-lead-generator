// lib/phone-repair.js
// Pure rules for the phone repair vertical: which listings are chains, which
// are the same shop twice, whether a shop opens early enough for the walk-in
// block, and the points and flags its profile adds. No I/O; the sweep in
// lib/phone-repair-refresh.js does the fetching and hands rows here.
import { matchChain, matchChainDomain } from "./chains.js";
import { getVertical } from "./verticals/index.js";

// ---------------------------------------------------------------------------
// Chains
// ---------------------------------------------------------------------------

// What to do with a listing by name and website.
//
// Carrier dealers are checked first. "Metro by T-Mobile" carries the words
// "T-Mobile", and an authorized retailer carries a carrier's name, so testing
// the exclude list first would drop dealers the rep wants to see. A dealer
// owner is often an independent with real card volume: flagged, not dropped.
export function classifyChain(b, chains = {}) {
  const check = matchChain(b.name, chains.check);
  if (check) return { action: "check", brand: check };
  const brand = matchChain(b.name, chains.exclude) || matchChainDomain(b.website, chains.exclude_domains);
  if (brand) return { action: "exclude", brand };
  return { action: null, brand: null };
}

// ---------------------------------------------------------------------------
// Dedupe
// ---------------------------------------------------------------------------

const STREET_WORDS = {
  street: "st", drive: "dr", road: "rd", avenue: "ave", boulevard: "blvd",
  parkway: "pkwy", freeway: "fwy", highway: "hwy", lane: "ln", court: "ct",
  circle: "cir", place: "pl", trail: "trl", north: "n", south: "s",
  east: "e", west: "w", suite: "ste",
};

// "6037 Fry Rd Ste 144, Katy, TX 77449, USA" and "6037 FRY ROAD STE 144" both
// become "6037 fry rd". The unit is dropped: two listings at one street
// address with the same phone are one shop, and the permit file writes units
// differently from Google.
export function normalizeStreet(address) {
  const first = String(address || "").split(",")[0].toLowerCase().replace(/&/g, " and ");
  const words = first.replace(/[^a-z0-9#]+/g, " ").trim().split(/\s+/).filter(Boolean);
  const out = [];
  for (const w of words) {
    if (w.startsWith("#") || ["ste", "suite", "unit", "apt", "bldg", "building", "space", "spc"].includes(w)) break;
    out.push(STREET_WORDS[w] || w);
  }
  return out.join(" ");
}

// The last ten digits, so "+1 281-555-0100" and "(281) 555-0100" agree.
export function normalizePhone(phone) {
  const d = String(phone || "").replace(/\D/g, "");
  return d.length >= 10 ? d.slice(-10) : "";
}

// Second-level key for a shop. Both halves are required: a shared phone alone
// is a chain's call center, and a shared address alone is a strip mall.
export function phoneAddressKey(b) {
  const phone = normalizePhone(b.phone);
  const street = normalizeStreet(b.address);
  return phone && street ? `${phone}|${street}` : null;
}

// Split incoming listings into shops not seen before and duplicates of one
// already known (or of an earlier listing in the same batch). Dedupe runs by
// place_id first, then by phone plus street address.
export function dedupeShops(known, incoming) {
  const ids = new Set();
  const keys = new Map();
  for (const k of known || []) {
    if (k.place_id) ids.add(k.place_id);
    const key = phoneAddressKey(k);
    if (key && !keys.has(key)) keys.set(key, k.place_id);
  }
  const fresh = [];
  const duplicates = [];
  for (const b of incoming || []) {
    if (ids.has(b.place_id)) continue;
    const key = phoneAddressKey(b);
    if (key && keys.has(key)) {
      duplicates.push({ business: b, of: keys.get(key) });
      ids.add(b.place_id);
      continue;
    }
    ids.add(b.place_id);
    if (key) keys.set(key, b.place_id);
    fresh.push(b);
  }
  return { fresh, duplicates };
}

// ---------------------------------------------------------------------------
// Hours
// ---------------------------------------------------------------------------

const DAY_MIN = 24 * 60;
const WEEK_MIN = 7 * DAY_MIN;

function minuteOfWeek(p) {
  return p.day * DAY_MIN + (p.hour || 0) * 60 + (p.minute || 0);
}

// Is the shop open at this minute of the week, by Google's weekly periods?
// A period with no close is Google's way of saying open around the clock.
export function isOpenAt(hours, day, minuteOfDay) {
  const periods = hours && hours.periods;
  if (!Array.isArray(periods) || !periods.length) return null;
  const t = day * DAY_MIN + minuteOfDay;
  for (const p of periods) {
    if (!p.open) continue;
    if (!p.close) return true;
    const open = minuteOfWeek(p.open);
    let close = minuteOfWeek(p.close);
    if (close <= open) close += WEEK_MIN; // runs past Saturday night
    const tt = t < open ? t + WEEK_MIN : t;
    if (tt >= open && tt < close) return true;
  }
  return false;
}

// Open by the given hour on every weekday. Unknown hours answer null, which
// scores as neutral rather than as a shop that opens late.
export function opensByOnWeekdays(hours, hour = 10) {
  let known = false;
  for (let day = 1; day <= 5; day++) {
    const open = isOpenAt(hours, day, hour * 60);
    if (open === null) return null;
    known = true;
    if (!open) return false;
  }
  return known;
}

// ---------------------------------------------------------------------------
// Scoring profile
// ---------------------------------------------------------------------------

const POS_NAMES = ["Square", "Clover"];

export function repairSoftware(processors) {
  const pack = getVertical("phone_repair");
  const names = pack ? Object.keys(pack.software) : [];
  return (processors || []).filter((p) => names.includes(p));
}

export function posOnSite(processors) {
  return (processors || []).filter((p) => POS_NAMES.includes(p));
}

// The flags a phone repair shop carries. Codes are for filtering and tests;
// labels are what the route and the table print.
export function phoneRepairFlags(b) {
  const flags = [];
  if (b.chain_check) flags.push({ code: "chain_check", label: `Check: carrier dealer (${b.chain_check})` });
  const sw = repairSoftware(b.processor);
  if (sw.length) flags.push({ code: "repair_software", label: `${sw[0]}: built-in payments` });
  const pos = posOnSite(b.processor);
  if (pos.length) flags.push({ code: "pos", label: `${pos.join(" and ")} on site` });
  if (b.new_this_month) flags.push({ code: "new_this_month", label: "New this month" });
  return flags;
}

// Points and reasons for the phone repair profile on the Displacement track.
// Weights come from weights.displacement_profiles.phone_repair in config.json.
//
//   review count   more reviews, more walk-in traffic, more card volume
//   rating 4.0+    a small nudge; a well-run shop is a better conversation
//   open by 10     fits the 11 to 1 walk-in block on every weekday
//   Square/Clover  a known incumbent at the counter: switch conversation
//   repair POS     RepairDesk and the like bundle payments into the software
//                  the shop runs on, which makes a switch much harder
//   no website     neutral
export function phoneRepairDisplacement(b, w) {
  const why = [];
  const reviews = b.review_count || 0;
  const fullAt = w.review_full_at || 250;
  let score = Math.round(Math.min(reviews / fullAt, 1) * (w.review_max ?? 45));
  why.push(`${reviews} reviews`);

  if (b.rating != null && b.rating >= (w.rating_floor ?? 4.0)) {
    score += w.rating_points ?? 5;
    why.push(`rated ${b.rating}`);
  }

  const early = opensByOnWeekdays(b.hours, w.open_by_hour ?? 10);
  if (early === true) {
    score += w.open_early_points ?? 15;
    why.push(`open by ${w.open_by_hour ?? 10} AM on weekdays`);
  } else if (early === null) {
    why.push("hours not listed");
  }

  const pos = posOnSite(b.processor);
  if (pos.length) {
    score += w.pos_points ?? 10;
    why.push(`${pos.join(" and ")} on site: switch candidate`);
  }

  const sw = repairSoftware(b.processor);
  if (sw.length) {
    score -= w.repair_software_penalty ?? 20;
    why.push(`${sw[0]} repair software: payments built in, harder switch`);
  }

  if (!b.website) why.push("no website listed");
  score += w.icp_tiebreak ?? 0;
  return { score, why };
}

// The adjustments that ride on either track.
export function phoneRepairAdjustments(b, weights) {
  const w = (weights.displacement_profiles || {}).phone_repair || {};
  let points = 0;
  const why = [];
  if (b.new_this_month) {
    points += weights.new_this_month_points ?? 10;
    why.push("new this month");
  }
  if (b.chain_check) why.push(`check: carrier dealer (${b.chain_check})`);
  return { points, why, w };
}
