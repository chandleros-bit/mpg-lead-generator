// lib/phone-repair-live.js
// The real outside calls behind the monthly sweep, wired into the shape
// runRefresh takes. The command line and the cron both use this, so they run
// the same sweep.
import { searchTextIds, placeDetails } from "./places.js";
import { lookupOwner } from "./comptroller.js";
import { detectSiteProcessors, splitDetections } from "./processors.js";

export function liveDeps(cfg, { store, deadline = Infinity, log = () => {} }) {
  const pr = cfg.phoneRepair;
  const r = pr.refresh || {};
  const cache = new Map();
  const robotsCache = new Map();
  const appToken = (cfg.sources && cfg.sources.tabc && process.env[cfg.sources.tabc.app_token_env]) || null;
  return {
    store,
    deadline,
    log,
    searchIds: (textQuery) => searchTextIds({ apiKey: cfg.apiKey, textQuery, maxPages: r.max_pages ?? 3 }),
    details: (placeId) => placeDetails({ apiKey: cfg.apiKey, placeId }),
    scanSite: async (website, pack) => {
      const found = await detectSiteProcessors(website, {
        fetchImpl: fetch, cache, robotsCache, checkoutKeywords: pack.checkout_keywords, deadline,
      });
      const { processors, financing } = splitDetections(found);
      return { processor: processors, financing };
    },
    lookupOwner: (b) => lookupOwner(b, { appToken }),
  };
}
