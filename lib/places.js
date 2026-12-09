// lib/places.js
// The two Places API (New) calls the territory sweep makes, priced so a
// monthly refresh costs next to nothing:
//
//   searchTextIds   Text Search with a field mask of place ids only. Google
//                   bills that as Text Search Essentials (IDs Only), which has
//                   no charge, so every ZIP and query can be re-run each month.
//   placeDetails    one Place Details call per id, and only for ids not
//                   already stored, plus the top shops refreshed each month.
//
// Neither asks for reviews: phone repair scoring does not read review text,
// and reviews would move every call into the most expensive tier.
import { business } from "./models.js";
import { parseHours } from "./fetcher.js";
import { zipFromAddress } from "./territory.js";

export const TEXT_SEARCH_URL = "https://places.googleapis.com/v1/places:searchText";
export const DETAILS_URL = "https://places.googleapis.com/v1/places/";
export const IDS_FIELD_MASK = "places.id,nextPageToken";
export const DETAILS_FIELD_MASK = [
  "id", "displayName", "primaryType", "formattedAddress", "nationalPhoneNumber",
  "websiteUri", "rating", "userRatingCount", "businessStatus",
  "regularOpeningHours", "utcOffsetMinutes", "location",
].join(",");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function postJson(fetchImpl, url, headers, body, { retries = 3, backoffMs = 1000 } = {}) {
  for (let attempt = 0; attempt < retries; attempt++) {
    const resp = await fetchImpl(url, { method: "POST", headers, body: JSON.stringify(body) });
    if (resp.status === 429) { await sleep(2 ** attempt * backoffMs); continue; }
    if (!resp.ok) {
      const detail = await resp.text().catch(() => "");
      throw new Error(`Places error ${resp.status}${detail ? `: ${detail.slice(0, 300)}` : ""}`);
    }
    return resp.json();
  }
  throw new Error("Places rate limit: exhausted retries");
}

// Every place id a query returns, across up to maxPages pages of twenty.
export async function searchTextIds({ apiKey, textQuery, maxPages = 3, fetchImpl = fetch, backoffMs = 1000 }) {
  const headers = {
    "Content-Type": "application/json",
    "X-Goog-Api-Key": apiKey,
    "X-Goog-FieldMask": IDS_FIELD_MASK,
  };
  const ids = [];
  let pageToken = null;
  for (let page = 0; page < maxPages; page++) {
    const body = { textQuery, pageSize: 20, regionCode: "US" };
    if (pageToken) body.pageToken = pageToken;
    const data = await postJson(fetchImpl, TEXT_SEARCH_URL, headers, body, { backoffMs });
    for (const p of data.places ?? []) if (p.id && !ids.includes(p.id)) ids.push(p.id);
    pageToken = data.nextPageToken || null;
    if (!pageToken) break;
  }
  return ids;
}

export function parseDetails(p) {
  const address = p.formattedAddress ?? "";
  return business({
    place_id: p.id,
    name: (p.displayName && p.displayName.text) || "",
    category: "phone_repair",
    primary_type: p.primaryType ?? null,
    address,
    phone: p.nationalPhoneNumber ?? null,
    website: p.websiteUri ?? null,
    rating: p.rating ?? null,
    review_count: p.userRatingCount ?? 0,
    business_status: p.businessStatus ?? "",
    hours: parseHours(p),
    zip: zipFromAddress(address),
    lat: p.location ? p.location.latitude : null,
    lng: p.location ? p.location.longitude : null,
    source: "territory_sweep",
  });
}

export async function placeDetails({ apiKey, placeId, fetchImpl = fetch, retries = 3, backoffMs = 1000 }) {
  const headers = { "X-Goog-Api-Key": apiKey, "X-Goog-FieldMask": DETAILS_FIELD_MASK };
  for (let attempt = 0; attempt < retries; attempt++) {
    const resp = await fetchImpl(DETAILS_URL + encodeURIComponent(placeId), { headers });
    if (resp.status === 429) { await sleep(2 ** attempt * backoffMs); continue; }
    if (resp.status === 404) return null; // the listing was removed
    if (!resp.ok) {
      const detail = await resp.text().catch(() => "");
      throw new Error(`Place Details error ${resp.status}${detail ? `: ${detail.slice(0, 300)}` : ""}`);
    }
    return parseDetails(await resp.json());
  }
  throw new Error("Place Details rate limit: exhausted retries");
}
