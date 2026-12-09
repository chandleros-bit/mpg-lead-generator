# Phone repair vertical and the walk-in route

Date: 2026-12-09
Branch: `feat/phone-repair-vertical`

## Goal

Independent phone repair shops west of Houston, worked on foot. Each weekday
the desk hands the rep up to twenty shops in one zone, in driving order, with
Maps links, a CSV, the owner's name where public records give it, and a short
walk-in script. Outcomes logged at the counter feed the same daily
conversation count as the phones.

## Decisions

| Question | Decision |
|---|---|
| Scheduler | Vercel Cron. Weekday route at 12:30 UTC; monthly sweep on days 1 to 5 at 11:00 UTC, resumable. |
| Today list | Phone repair stays off the call desk's Today list. It has its own tab, Today's Route. |
| Start point | `ROUTE_START_LAT` / `ROUTE_START_LNG` pick the first stop and nothing else. The Maps links carry no origin (Option 1), so the start point is in no response, link, CSV or log. |
| Hosted access | The production domain has no Vercel login, only the app passphrase. Option 1 makes that acceptable: nothing sensitive is served. |
| Owner | Texas Comptroller sales tax permit open data (dataset jrea-zgmq). A name only for sole proprietors; LLCs give the company name and the owner stays blank. |
| Top shops | Each monthly sweep also refreshes Place Details for the top 25 shops by score. |
| Live changes | No live schema change and no full sweep until the user approves. |

## Data flow

1. **Search** (`lib/places.js`): Text Search with the field mask
   `places.id,nextPageToken`, up to three pages, for each of 4 queries times
   12 ZIPs. Ids only is billed as Essentials IDs Only, which is free.
2. **Look up** only ids that are neither stored nor excluded, with a details
   mask of id, name, type, address, phone, website, rating, review count,
   status, hours, UTC offset and location. No reviews.
3. **Screen** (`lib/phone-repair-refresh.js#screen`): removed listing,
   closed, outside the ZIPs, a rejected primary type, or a chain. Each goes to
   `excluded_places` with its reason and is never looked up again.
4. **Classify chains** (`lib/phone-repair.js#classifyChain`): the dealer list
   is checked first so "Metro by T-Mobile" is flagged, not excluded under
   "T-Mobile". Apple is excluded by domain, so an independent shop with Apple
   in its name stays.
5. **Dedupe** against stored and accepted shops by place id, then by phone
   plus normalized street.
6. **Enrich** new shops once: site scan for processors and repair software,
   then the permit lookup.
7. **Re-detail** the top 25 stored shops by score; a shop now listed as
   permanently closed keeps its row and gets a `closed` flag that takes it off
   the route.
8. **Score** every shop again so "new this month" comes off the month after,
   and save through `save_run`.

A run stops starting new work at its deadline. Unfinished shops stay unknown
and are picked up next run; the month is marked done in `jobs` only when
every lookup finished.

## Scoring

Displacement profile `phone_repair`, weights in config:

- reviews: up to 45 points, full at 250 reviews
- 5 points at 4.0 stars and up
- 15 points when open by 10 AM every weekday listed
- 10 points and a flag for Square or Clover on the site
- minus 20 and a flag for repair software with built-in payments
- 10 points and a flag for new this month (never in the seed month)
- no website is neutral

## Route

`lib/route-day.js` composes a weekday route: the zone after the last stored
day (wrapping), then up to 20 shops in that zone's ZIPs that are new or due a
come-back, by score, then nearest neighbor from the start point. The day is
stored in `route_days` and frozen. `lib/route.js#mapsLinks` splits the stops
into Google Maps links of at most nine waypoints: the first link has no
origin and ten stops, each later link starts at the previous link's last stop.

## Statuses

New, Talked, Statement received, Come back (with a date), Not a fit, Do not
contact. Talked and Statement received count as conversations. Come back
keeps the shop on the call status and brings it back to a route on its date;
the API refuses one without a date. Statements is a filter on every tab.

## Walk-in script

About seventy words: a free statement audit, the yearly cost in dollars, no
savings promised before the statement is read, dual pricing or a cash
discount and never surcharging. Tests enforce the word count, the wording
rules and the absence of em dashes.

## Schema

`supabase/schema.sql` adds `leads.zip`, `lat`, `lng`, `flags`; tables
`excluded_places`, `route_days` and `jobs` with row level security; the two
outcomes in `calls_outcome_check`; and the new columns in `save_run`. It is
applied by hand, after approval.

## Testing

All outside calls are injected. Tests cover dedupe, chains, scoring, zone
rotation with wrap-around and weekends, stop selection, nearest-neighbor
order, Maps link chunking, the sweep (seed, monthly, deadline, failures,
closures, re-detailing), the permit matcher, the copy rules, and that the
start point never appears in the route API's JSON or CSV.
