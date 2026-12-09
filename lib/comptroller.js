// lib/comptroller.js
// Owner names from the Texas Comptroller's Active Sales Tax Permit Holders
// file, published as open data on data.texas.gov (dataset jrea-zgmq, the same
// SODA API lib/tabc.js reads). Public, documented, and meant to be queried,
// so no scraping is involved.
//
// What it can and cannot say:
//   - The permit is matched to a shop by street address and ZIP, and by name
//     when several permits share the address.
//   - For a sole proprietor (organization type IS) the permit holder is a
//     person, and that name is the owner.
//   - For an LLC or corporation the holder is the company. Its name is kept
//     as the legal entity, and the owner is left blank for the rep to fill in.
//     The officers are on the franchise tax public information report, which
//     is not in the open data, so it is not guessed at.
import { normalizeStreet } from "./phone-repair.js";
import { normalizeName } from "./chains.js";

export const PERMIT_DATASET = "jrea-zgmq";

// Sole proprietor. Every other organization type holds the permit as a company.
const INDIVIDUAL = new Set(["IS"]);

export function permitQueryUrl({ zip, streetNumber, dataset = PERMIT_DATASET }) {
  const n = String(streetNumber).replace(/[^0-9A-Za-z-]/g, "");
  const z = String(zip).replace(/\D/g, "").slice(0, 5);
  const where = `outlet_zip_code='${z}' AND starts_with(outlet_address, '${n} ')`;
  const select = "taxpayer_name,taxpayer_organization_type,outlet_name,outlet_address,outlet_zip_code,outlet_permit_issue_date";
  return `https://data.texas.gov/resource/${dataset}.json?$select=${encodeURIComponent(select)}` +
    `&$where=${encodeURIComponent(where)}&$limit=50`;
}

function words(s) {
  const stop = new Set(["llc", "inc", "co", "corp", "the", "and", "of", "ltd", "lp", "pllc", "dba"]);
  return new Set(normalizeName(s).split(" ").filter((w) => w.length > 1 && !stop.has(w)));
}

function nameOverlap(a, b) {
  const wa = words(a);
  for (const w of words(b)) if (wa.has(w)) return true;
  return false;
}

// The permit for a shop, or null. The permit must sit at the shop's street
// address and share a word with its name: a lone permit at the address can
// belong to the last tenant, and a strip center holds a dozen. Two candidates
// that both fit is no match at all rather than a coin flip.
export function matchPermit(shop, rows) {
  const street = normalizeStreet(shop.address);
  if (!street) return null;
  const here = (rows || []).filter((r) => normalizeStreet(r.outlet_address) === street);
  const named = here.filter((r) => nameOverlap(shop.name, r.outlet_name) || nameOverlap(shop.name, r.taxpayer_name));
  return named.length === 1 ? named[0] : null;
}

// "JENNY I LOPEZ" -> "Jenny I Lopez".
const KEEP_UPPER = new Set(["llc", "pllc", "lp", "llp", "dba", "ii", "iii", "iv"]);

export function titleCase(s) {
  return String(s || "").toLowerCase().trim().split(/\s+/).filter(Boolean)
    .map((w) => {
      if (KEEP_UPPER.has(w.replace(/[^a-z]/g, ""))) return w.toUpperCase();
      return w.replace(/^([^a-z]*)([a-z])/, (_, pre, c) => pre + c.toUpperCase());
    })
    .join(" ");
}

// The owner record saved on the lead.
export function ownerFromPermit(row) {
  if (!row) return null;
  const individual = INDIVIDUAL.has(String(row.taxpayer_organization_type || "").toUpperCase());
  return {
    name: individual ? titleCase(row.taxpayer_name) : null,
    entity: individual ? null : titleCase(row.taxpayer_name),
    title: individual ? "Owner" : null,
    source: "comptroller",
    confidence: individual ? "high" : "entity_only",
  };
}

export async function lookupOwner(shop, { fetchImpl = fetch, appToken } = {}) {
  const num = (String(shop.address || "").match(/^\s*(\d+[A-Za-z]?)/) || [])[1];
  if (!num || !shop.zip) return null;
  try {
    const headers = appToken ? { "X-App-Token": appToken } : {};
    const resp = await fetchImpl(permitQueryUrl({ zip: shop.zip, streetNumber: num }), { headers });
    if (!resp || !resp.ok) return null;
    return ownerFromPermit(matchPermit(shop, await resp.json()));
  } catch {
    return null;
  }
}
