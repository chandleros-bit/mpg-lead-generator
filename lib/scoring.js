import { scoredLead } from "./models.js";
import { tierOf, isFinancing, isRecurring } from "./processors.js";
import { VERTICALS, getVertical } from "./verticals/index.js";
import { keywordHits } from "./verticals/match.js";
import { phoneRepairDisplacement, repairSoftware } from "./phone-repair.js";

// A customer complaining about what the card costs them. The merchant is
// passing cost through and the customer noticed — an opening, and a rough one.
export const FEE_KEYWORDS = ["surcharge", "cash only", "card fee", "adds 3", "card minimum",
  "convenience fee", "fee to use card", "extra to use card",
  "processing fee", "3% fee"];

// A merchant already posting two prices. This is a different lead from a fee
// complaint and must not wear its label: the shop is doing the thing, usually
// badly and often non-compliantly, and is one call from doing it right. The rep
// opens on "let me make sure that is set up legally", not on "your fees are
// high". Applies to every vertical — a restaurant posting a cash price is the
// same conversation as a shop posting one.
export const DUAL_PRICING_KEYWORDS = ["cash discount", "cash price", "card price",
  "dual pricing", "non-cash adjustment"];

export const FRICTION_KEYWORDS = ["card declined", "machine down", "card reader", "terminal",
  "system was down", "couldn't take card", "card wasn't working"];

// Volume potential per vertical, used on the Greenfield track. Each pack sets
// its own (lib/verticals/). Auto repair sits up with the food verticals for a
// different reason: fewer tickets, each worth two orders of magnitude more, so
// monthly card volume lands in the same band.
export const VERTICAL_VOLUME = Object.freeze(Object.fromEntries(
  Object.values(VERTICALS).map((p) => [p.id, p.volume])
));

// ---------------------------------------------------------------------------
// High-ticket proxies
//
// The dual-pricing pitch is sized in dollars, not percentages, so the ticket is
// what decides whether a lead is worth a drive. These read the shop's own name
// and the reviews Google surfaced — both free, both pre-contact. They are
// proxies and are weighted as proxies: they nudge the ranking, they do not
// carry a lead on their own, and they are never quoted to the merchant. The
// number that goes in front of an owner comes off their statement.
// ---------------------------------------------------------------------------

// Work that carries a materially larger ticket than routine service, per pack.
// A keyword ending in "*" is a prefix; see lib/verticals/match.js.
export const HIGH_TICKET_KEYWORDS = Object.freeze(Object.fromEntries(
  Object.values(VERTICALS)
    .filter((p) => p.high_ticket_keywords.length)
    .map((p) => [p.id, p.high_ticket_keywords])
));

// A posted labor rate at or above this is an independent shop billing real
// hours, not a quick-lube. The modal band in the 2025 PartsTech shop survey was
// $120–$159/hr, so $100 is a deliberately conservative floor.
export const LABOR_RATE_FLOOR = 100;

// Nobody bills four figures an hour. Anything above this is a total, a part, or
// a typo — whichever pattern found it — and the figure is read back to the rep
// as "labor rate around $X/hr", so a bill parsed as a rate is a fabricated fact
// on the lead card. Rejected rather than clamped: a wrong number is worse than
// no number. European and exotic specialists top out near $300, so 400 clears
// the real market with room.
export const LABOR_RATE_CEILING = 400;

// Two ways a rate shows up in review text, and both demand the word "hour" or
// the word "rate". An amount merely sitting near "labor" is usually the labor
// line off an invoice — "labor and parts came to $850" — not a posted hourly.
const RATE_PER_HOUR_RE = /\$\s?(\d{2,4})(?:\.\d{2})?\s*(?:\/|per\s+|an?\s+)?\s*(?:hr|hour)\b/gi;
const POSTED_RATE_RE = /(?:labou?r|shop|hourly)\s+rate\b[^.$]{0,20}\$\s?(\d{2,4})/gi;

// Highest plausible hourly figure the reviews mention, or null. Highest rather
// than first because a review quoting both a shop rate and a dealer's quotes
// the dealer to complain about it.
export function laborRateMentioned(reviewTexts) {
  const text = reviewTexts.join(" ").toLowerCase();
  let best = null;
  for (const re of [RATE_PER_HOUR_RE, POSTED_RATE_RE]) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(text))) {
      const n = Number(m[1]);
      if (!Number.isFinite(n) || n > LABOR_RATE_CEILING) continue;
      if (best === null || n > best) best = n;
    }
  }
  return best;
}

// Matching rules live in lib/verticals/match.js: whole word with an optional
// plural, or a prefix when the pack marks the keyword with "*" ("euro*" reaches
// European and EuroTech but not "Neuro Motors"). The chip prints the keyword
// back to the rep, so a match inside an unrelated word is a wrong claim.
export function specialtyHits(category, name, reviewTexts) {
  const kws = HIGH_TICKET_KEYWORDS[category];
  if (!kws) return [];
  return keywordHits(kws, `${name || ""} ${reviewTexts.join(" ")}`);
}

export const SPECIALTY_POINTS_EACH = 4;
export const LABOR_RATE_POINTS = 4;
// A financing widget on the site (CareCredit, GreenSky, Wisetack) is the
// business telling us its customers finance the ticket.
export const FINANCING_POINTS = 4;

// Returns [points, evidence]. Verticals with no keyword list score zero and
// gain no chips, so this is inert for every vertical but the ones opted in.
export function highTicketPoints(category, name, reviewTexts, wmax, financing = [], financingPts = FINANCING_POINTS,
  specialtyPts = SPECIALTY_POINTS_EACH) {
  if (!wmax || !HIGH_TICKET_KEYWORDS[category]) return [0, { specialties: [], laborRate: null }];
  const specialties = specialtyHits(category, name, reviewTexts);
  // Hourly rates are an auto repair signal. Other trades quote jobs, not hours,
  // and a "$150 an hour" in a dental review is not anything we can use.
  const pack = getVertical(category);
  const rate = pack && pack.labor_rate ? laborRateMentioned(reviewTexts) : null;
  let pts = specialties.length * specialtyPts;
  if (rate !== null && rate >= LABOR_RATE_FLOOR) pts += LABOR_RATE_POINTS;
  if (financing.length) pts += financingPts;
  return [Math.min(pts, wmax), { specialties, laborRate: rate }];
}

// Banker's rounding (half to even). Originally here to match Python's round();
// the Python path is gone, but this stays because every score on record was
// computed with it — switching to Math.round would shift results on exact .5
// values for no benefit.
export function pyRound(x) {
  const floor = Math.floor(x);
  const frac = x - floor;
  if (Math.abs(frac - 0.5) < 1e-9) {
    return floor % 2 === 0 ? floor : floor + 1;
  }
  return Math.round(x);
}

export function classifyTrack(b, icp, greenfieldCutoff) {
  if (!icp.has(b.category)) return "low_fit";
  if (b.review_count < greenfieldCutoff) return "greenfield";
  return "displacement";
}

export const DEFAULT_VOLUME_CONFIDENCE = { full_at: 20, half_at: 10 };

// How much we trust a rating, given how many reviews it rests on. The old code
// used a hard cutoff at 20, which made 8–19 a dead zone: a business classifies
// as Displacement at 8+ reviews but earned nothing from the heaviest weight
// until 20, so a genuinely bad salon with 15 reviews was capped near Cold.
//
// Below half_at a rating is one bad night, so it still earns nothing — that part
// of the cliff is deliberate. Between half_at and full_at the signal is real but
// thin, and it's paid at half weight rather than ignored.
export function volumeConfidence(reviewCount, vc = DEFAULT_VOLUME_CONFIDENCE) {
  if (reviewCount >= vc.full_at) return 1.0;
  if (reviewCount >= vc.half_at) return 0.5;
  return 0.0;
}

export function dissatisfactionPoints(rating, reviewCount, wmax, vc = DEFAULT_VOLUME_CONFIDENCE) {
  if (rating === null || rating === undefined || rating > 4.2) return 0;
  const confidence = volumeConfidence(reviewCount, vc);
  if (confidence === 0) return 0;
  const r = Math.max(rating, 3.0);
  const frac = (4.2 - r) / (4.2 - 3.0); // 0 at 4.2, 1 at 3.0
  return pyRound(frac * wmax * confidence);
}

export function painHits(reviewTexts) {
  const text = reviewTexts.join(" ").toLowerCase();
  const groups = {
    fees: FEE_KEYWORDS,
    dual_pricing: DUAL_PRICING_KEYWORDS,
    friction: FRICTION_KEYWORDS,
  };
  return Object.keys(groups).filter((g) => groups[g].some((kw) => text.includes(kw)));
}

export function keywordPainPoints(reviewTexts, wmax) {
  const hits = painHits(reviewTexts);
  return [Math.min(wmax, hits.length * 6), hits];
}

// Review phrases that corroborate a genuinely absent website. This is the only
// route to "confirmed" available today: when websiteUri is null there is no URL
// to probe, so absence cannot be verified by fetching anything.
export const NO_SITE_KEYWORDS = ["cash only", "call to order", "no website", "call ahead to order"];

export const DEFAULT_WEBSITE_UNKNOWN = { tech_points: 8, setup_gap_factor: 0.5 };

// `website: null` conflates two very different things: "this business has no
// website" and "Places didn't give us one". Places' websiteUri is frequently
// unpopulated for businesses that do have a site, and lib/tabc.js hardcodes it
// to null because the TABC dataset has no website column at all. Treating that
// absence as fact was the single biggest source of invented points.
export function websiteStatus(website, reviewTexts = []) {
  if (website) return "present";
  const text = reviewTexts.join(" ").toLowerCase();
  if (NO_SITE_KEYWORDS.some((k) => text.includes(k))) return "absent_confirmed";
  return "unknown";
}

export function techPoints(website, reviewTexts, wmax, cfg = DEFAULT_WEBSITE_UNKNOWN) {
  const text = reviewTexts.join(" ").toLowerCase();
  const status = websiteStatus(website, reviewTexts);
  let pts = 0;
  if (status === "absent_confirmed") pts += 18;
  else if (status === "unknown") pts += cfg.tech_points;
  if (text.includes("cash only")) pts += 2;
  return Math.min(pts, wmax);
}

// Service businesses (dentists, HVAC, med spas) almost never carry a Google
// price level, so the price half of volumePoints is a constant for them. Review
// count alone is the honest volume proxy: full points at fullAt reviews.
export function reviewVolumePoints(reviewCount, wmax, fullAt = 150) {
  return pyRound(Math.min((reviewCount || 0) / fullAt, 1) * wmax);
}

// Displacement weights for a lead. A pack can name a profile in
// weights.displacement_profiles; its values override the base displacement
// weights. The service profile exists because these niches mostly sit at 4.7
// stars and up: a bad rating, the heaviest base signal, almost never fires, so
// bundled software, financing, and high-ticket work have to carry the score.
export function displacementWeights(weights, category) {
  const pack = getVertical(category);
  const name = pack && pack.scoring_profile;
  const profile = name ? (weights.displacement_profiles || {})[name] : null;
  const own = (pack && pack.scoring) || {};
  // A pack's own overrides win over its profile, which wins over the base.
  if (!profile && !Object.keys(own).length) return weights.displacement;
  return { ...weights.displacement, ...(profile || {}), ...own };
}

export function volumePoints(priceLevel, reviewCount, wmax) {
  const pl = priceLevel === null || priceLevel === undefined ? 1 : priceLevel;
  const pricePts = (pl / 4) * 10;
  const rcPts = Math.min(reviewCount / 200, 1.0) * 10;
  return pyRound(Math.min(pricePts + rcPts, wmax));
}

const TIER_RANK = { integrated_software: 3, card_present: 2, ambiguous: 1, online_checkout: 0 };

// The strongest tier on the site wins: a Clover register plus Stripe gift cards
// is still a card-present target, and a shop running Tekmetric plus a Stripe
// booking deposit is an integrated-software target.
function bestProcessor(processors) {
  const list = (processors || []).filter((n) => !isFinancing(n) && !isRecurring(n));
  if (!list.length) return null;
  return list.sort((a, b) => TIER_RANK[tierOf(b)] - TIER_RANK[tierOf(a)])[0];
}

// Paid by acceptance channel, not by mere detection. Detecting *a* processor is
// not evidence we can win the account — only a card-present one is.
// integratedMax defaults to cardPresentMax so an un-tuned config still pays a
// management-platform hit at least what a POS hit earns — never less.
export function processorPoints(processors, cardPresentMax, ambiguousMax = 0, integratedMax = cardPresentMax) {
  const top = bestProcessor(processors);
  if (!top) return 0;
  const tier = tierOf(top);
  if (tier === "integrated_software") return integratedMax;
  if (tier === "card_present") return cardPresentMax;
  if (tier === "ambiguous") return ambiguousMax;
  return 0;
}

export function processorChip(processors, softwareLabel = "shop software") {
  const top = bestProcessor(processors);
  if (!top) return null;
  const tier = tierOf(top);
  if (tier === "integrated_software") {
    return `${top} ${softwareLabel} — bundled payments, rate rarely shopped`;
  }
  if (tier === "card_present") return `${top} POS detected — card-present`;
  if (tier === "ambiguous") return `${top} detected — channel unknown`;
  return `${top} on site (online checkout — not our lane)`;
}

export function recencyPoints(reviewCount, greenfieldCutoff, wmax) {
  if (reviewCount >= greenfieldCutoff) return 0;
  return pyRound(((greenfieldCutoff - reviewCount) / greenfieldCutoff) * wmax);
}

// How long a licence stays "new", and how much of the recency weight the
// oldest one in the window still earns. The window matches the default
// sources.tabc.since_days, so it spans exactly what the feed returns.
export const DEFAULT_LICENCE_RECENCY = { window_days: 120, floor: 0.4 };

// Recency taken from the licence date itself.
//
// Everywhere else recency is proxied from review_count, and for a Places
// business that is fair: few reviews means new. A TABC row has no reviews at
// all, so the proxy paid every licence the full weight no matter its age — a
// permit issued this week and one issued four months ago scored identically,
// and a run's TABC rows collapsed onto a single number (116 restaurants, all
// 78, in one live query).
//
// Decays linearly and stops at a floor rather than zero: everything the feed
// returns is a new business, and the oldest of them is still greenfield, just
// less urgent than this morning's. Returns null for anything that is not a
// readable date, so the caller keeps the review-count proxy.
export function licenceRecencyPoints(licensedOn, wmax, cfg = DEFAULT_LICENCE_RECENCY, now = new Date()) {
  const t = Date.parse(licensedOn);
  if (!Number.isFinite(t)) return null;
  const windowDays = cfg.window_days ?? DEFAULT_LICENCE_RECENCY.window_days;
  const floor = cfg.floor ?? DEFAULT_LICENCE_RECENCY.floor;
  const ageDays = (now.getTime() - t) / 86400000;
  // A future-dated permit is as new as it gets, not more than.
  const travelled = Math.min(1, Math.max(0, ageDays) / windowDays);
  return pyRound(wmax * (1 - (1 - floor) * travelled));
}

// Whole days since a licence was issued, or null when the date is unreadable.
export function licenceAgeDays(licensedOn, now = new Date()) {
  const t = Date.parse(licensedOn);
  if (!Number.isFinite(t)) return null;
  return Math.max(0, Math.floor((now.getTime() - t) / 86400000));
}

export function volumePotentialPoints(vertical, priceLevel, wmax) {
  const base = VERTICAL_VOLUME[vertical] ?? 0.6;
  const pl = (priceLevel === null || priceLevel === undefined ? 1 : priceLevel) / 4;
  return pyRound((0.6 * base + 0.4 * pl) * wmax);
}

export function setupGapPoints(website, reviewTexts, wmax, cfg = DEFAULT_WEBSITE_UNKNOWN) {
  const status = websiteStatus(website, reviewTexts);
  if (status === "present") return pyRound(wmax * 0.3);
  if (status === "unknown") return pyRound(wmax * cfg.setup_gap_factor);
  return wmax; // absent_confirmed
}

// Where each signal comes from. Only cross-origin agreement is corroboration:
// rating and keyword-pain both read the same ~5 reviews Google chose to surface,
// so if that sample is unrepresentative they are wrong together. Two of them
// agreeing is one source speaking twice.
export const SIGNAL_ORIGIN = {
  confirmed_source: "public_record",      // an issued TABC licence
  card_present_processor: "site_fingerprint", // a POS SDK on their own site
  integrated_software: "site_fingerprint",    // a management platform on their own site
  rating_dissatisfaction: "review_corpus",
  keyword_pain: "review_corpus",
  website_absent_confirmed: "review_corpus",
};

// The independent evidence that actually fired. Deliberately excludes every
// proxy the rest of this spec spent its time distrusting: an unlisted website,
// a review count on its own, a price level, and ambiguous or online-only
// processor hits.
export function collectSignals(b, weights) {
  const vc = weights.volume_confidence ?? DEFAULT_VOLUME_CONFIDENCE;
  const signals = [];

  if (b.source === "tabc") signals.push("confirmed_source");

  const top = bestProcessor(b.processor);
  if (top && tierOf(top) === "integrated_software") signals.push("integrated_software");
  else if (top && tierOf(top) === "card_present") signals.push("card_present_processor");

  // Full volume confidence only. A thin 10–19-review rating scores at half
  // weight but corroborates nothing.
  if (b.rating !== null && b.rating !== undefined && b.rating <= 4.2 &&
      volumeConfidence(b.review_count, vc) === 1) {
    signals.push("rating_dissatisfaction");
  }

  if (painHits(b.review_texts).length > 0) signals.push("keyword_pain");

  if (websiteStatus(b.website, b.review_texts) === "absent_confirmed") {
    signals.push("website_absent_confirmed");
  }

  return signals;
}

// Computed from the signal list alone — never from the score. A Hot score built
// entirely from proxies is exactly the case this exists to catch.
export function computeConfidence(signals) {
  if (!signals || signals.length === 0) return "low";
  const hasNonReview = signals.some((s) => SIGNAL_ORIGIN[s] !== "review_corpus");
  if (signals.length >= 2 && hasNonReview) return "high";
  // Covers one signal of any strength, and two-or-more that are all review-derived.
  return "medium";
}

function bucketFor(score, buckets) {
  if (score >= buckets.hot) return "hot";
  if (score >= buckets.warm) return "warm";
  return "cold";
}

function label(category) {
  const spaced = category.replace(/_/g, " ");
  return spaced.charAt(0).toUpperCase() + spaced.slice(1).toLowerCase();
}

export function scoreBusiness(b, weights, icp) {
  const cutoff = weights.greenfield_review_cutoff;
  const track = classifyTrack(b, icp, cutoff);
  const why = [];

  if (track === "low_fit") {
    return scoredLead({
      business: b, track, score: 0, bucket: "cold",
      why: [`Low-fit • ${label(b.category)} • outside target verticals`],
    });
  }

  const wu = weights.website_unknown ?? DEFAULT_WEBSITE_UNKNOWN;
  const siteStatus = websiteStatus(b.website, b.review_texts);

  let score;
  const profileName = (getVertical(b.category) || {}).scoring_profile;
  if (track === "displacement" && profileName === "phone_repair") {
    // Phone repair scores on walk-in signals (traffic, hours, what is at the
    // counter) rather than the base displacement mix. It keeps the track: a
    // shop with reviews is still a switch conversation.
    const w = displacementWeights(weights, b.category);
    const pr = phoneRepairDisplacement(b, w);
    score = pr.score;
    why.push(`Displacement • ${label(b.category)}`, ...pr.why);
  } else if (track === "displacement") {
    const w = displacementWeights(weights, b.category);
    const vc = weights.volume_confidence ?? DEFAULT_VOLUME_CONFIDENCE;
    const dis = dissatisfactionPoints(b.rating, b.review_count, w.dissatisfaction_max, vc);
    const [pain, hits] = keywordPainPoints(b.review_texts, w.keyword_pain_max);
    const tech = techPoints(b.website, b.review_texts, w.tech_max, wu);
    const vol = w.volume_by_reviews
      ? reviewVolumePoints(b.review_count, w.volume_max, w.volume_full_at)
      : volumePoints(b.price_level, b.review_count, w.volume_max);
    const proc = processorPoints(
      b.processor, w.processor_max ?? 0, w.processor_ambiguous_max ?? 0,
      w.processor_integrated_max ?? w.processor_max ?? 0,
    );
    const financing = b.financing ?? [];
    // Recurring billing stands in for financing in niches that declare it:
    // a pest company with autopay has a book of cards on file, which is the
    // card volume a residual is paid on.
    const recurPack = getVertical(b.category);
    const recurring = recurPack && Object.keys(recurPack.recurring).length ? (b.recurring ?? []) : [];
    const [ticket, tev] = highTicketPoints(b.category, b.name, b.review_texts, w.high_ticket_max ?? 0,
      financing.length ? financing : recurring, w.financing_points ?? FINANCING_POINTS,
      w.specialty_points ?? SPECIALTY_POINTS_EACH);
    score = dis + pain + tech + vol + proc + ticket + w.icp_tiebreak;

    why.push(`Displacement • ${label(b.category)}`);
    const pack = getVertical(b.category);
    const pchip = processorChip(b.processor, pack ? pack.software_chip : undefined);
    if (pchip) why.push(pchip);
    if (financing.length) why.push(`offers customer financing (${financing.join(", ")})`);
    if (recurring.length) why.push(`bills customers online (${recurring.join(", ")})`);
    if (tev.specialties.length) {
      why.push(`high-ticket work: ${tev.specialties.slice(0, 3).join(", ")}`);
    }
    if (tev.laborRate !== null && tev.laborRate >= LABOR_RATE_FLOOR) {
      why.push(`labor rate around $${tev.laborRate}/hr mentioned in reviews`);
    }
    // Chip whenever the rating actually earned points — never a scoring signal
    // with no stated reason. Half-weight hits say so, so a thin sample doesn't
    // read with the same authority as 200 reviews.
    if (dis > 0) {
      const thin = volumeConfidence(b.review_count, vc) < 1;
      why.push(`rating ${b.rating} on ${b.review_count} reviews${thin ? " (thin sample — half weight)" : ""}`);
    }
    if (hits.includes("fees")) why.push('fee complaints in reviews ("surcharge"/"cash only")');
    if (hits.includes("dual_pricing")) {
      why.push("cash/card pricing in reviews — already running dual pricing");
    }
    if (hits.includes("friction")) why.push("payment-friction complaints in reviews");
    if (siteStatus === "absent_confirmed") why.push("no website — confirmed by reviews");
    else if (siteStatus === "unknown") why.push("no website listed (unconfirmed)");
  } else { // greenfield
    const w = weights.greenfield;
    // A licence date is a fact; a low review count is an inference. Prefer
    // the fact when the row carries one.
    const licenceRec = b.licensed_on
      ? licenceRecencyPoints(b.licensed_on, w.recency_max, w.licence_recency ?? DEFAULT_LICENCE_RECENCY)
      : null;
    const rec = licenceRec ?? recencyPoints(b.review_count, cutoff, w.recency_max);
    const volp = volumePotentialPoints(b.category, b.price_level, w.volume_potential_max);
    const gap = setupGapPoints(b.website, b.review_texts, w.setup_gap_max, wu);
    score = rec + volp + gap + w.icp_tiebreak;

    why.push(`Greenfield • ${label(b.category)}`);
    // A TABC row is a licence the state actually issued. A Places row is a guess
    // off a low review count. They are not the same claim and must not read the
    // same — this was the review's point #6.
    if (b.source === "tabc") {
      // The age is on the chip because it is now part of the score: without it
      // two licences would show the same reason and different numbers.
      const age = licenceAgeDays(b.licensed_on);
      why.push(age === null
        ? "confirmed new — TABC license issued recently"
        : `confirmed new — TABC license issued ${b.licensed_on} (${age} days ago)`);
    } else {
      why.push(`${b.review_count} reviews (new — inferred, not confirmed)`);
    }
    if (siteStatus === "absent_confirmed") why.push("no website — needs full setup");
    else if (siteStatus === "unknown") why.push("no website listed (unconfirmed)");
    // No points on this track — Greenfield already pays auto repair through
    // VERTICAL_VOLUME. The chip is here for routing: it tells you which new
    // shop is worth the drive.
    const spec = specialtyHits(b.category, b.name, b.review_texts);
    if (spec.length) why.push(`high-ticket work: ${spec.slice(0, 3).join(", ")}`);
  }

  // Doesn't move the score — a temporarily closed business is worth the same
  // once it reopens. It's a "don't dial this today" warning, so it rides along
  // as a chip. CLOSED_PERMANENTLY never reaches scoring; pipeline drops it.
  if (b.business_status === "CLOSED_TEMPORARILY") {
    why.push("temporarily closed — verify before calling");
  }

  // Which specialty phrase surfaced the shop. Not a scoring signal — a routing
  // note, so a "transmission repair shop" hit reads differently from a generic
  // one at the same score.
  if (b.source === "places_text" && b.matched_query) {
    why.push(`found via specialty search: "${b.matched_query}"`);
  }

  // Confidence is a second, orthogonal axis: the score says how good the lead
  // looks, this says how much of that to believe. Derived from the signal list
  // only — business_status deliberately does not cap it, because a temporarily
  // closed business's evidence is exactly as strong as it was. The warn chip
  // above is what says "don't dial today".
  // Phone repair rides on both tracks. A shop first seen in the latest monthly
  // refresh gets a boost so it is visited while it is new. Repair software is
  // a penalty on Greenfield too; the Displacement profile already took it.
  if (profileName === "phone_repair") {
    if (b.new_this_month) {
      score += weights.new_this_month_points ?? 10;
      why.push("new this month");
    }
    const sw = repairSoftware(b.processor);
    if (track === "greenfield" && sw.length) {
      const pw = (weights.displacement_profiles || {}).phone_repair || {};
      score -= pw.repair_software_penalty ?? 20;
      why.push(`${sw[0]} repair software: payments built in, harder switch`);
    }
    if (b.chain_check) why.push(`check: carrier dealer (${b.chain_check})`);
  }

  const signals = collectSignals(b, weights);
  const confidence = computeConfidence(signals);

  score = Math.max(0, Math.min(100, pyRound(score)));
  return scoredLead({
    business: b, track, score, bucket: bucketFor(score, weights.buckets), why, signals, confidence,
  });
}
