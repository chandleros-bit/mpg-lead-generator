# MPG Merchant Services Lead Generator — Dashboard

A web app that finds Houston-area merchants (Google Places API), scores them on a
two-track model (Displacement vs. Greenfield), and generates track-aware outreach
copy — email, SMS, and voicemail — that you copy and send yourself.

Ships as a static dashboard plus one Vercel Function (`api/leads.js`).
Your Places API key stays server-side in the function and is never exposed to the
browser.

## Quick start (demo mode — no API key needed)

```bash
npx vercel dev           # serves public/ + the function locally
```

Open <http://localhost:3000/?demo=1>. Demo mode loads bundled sample merchants
(`public/demo_places.json`) so you can see the whole dashboard before wiring up
your key — no key, no passphrase.

## Live mode (real leads)

1. Get a Google Places API key with the **Places API (New)** enabled.
2. Create a `.env` in the repo root (gitignored):
   ```bash
   GOOGLE_PLACES_API_KEY="your-key-here"
   APP_PASSPHRASE="something-only-you-know"
   ```
3. Run `npx vercel dev` and open <http://localhost:3000> (no `?demo=1`).

Live mode prompts for the passphrase, then click **Refresh leads** to pull and
score a fresh batch.

Pick the vertical, city (or ZIP), state, and distance on the dashboard. Each run
is one vertical in one market. Leaving City blank uses the default `market` and
`location` in `config.json`; leaving Vertical on "Mixed" uses the `verticals`
list there.

Edit the defaults, `score_threshold`, weights, and your personal / CAN-SPAM
details in `config.json`.
Keep `public/config.json` in sync — the browser reads a few display fields from it.
Secrets live in env vars, never in the repo.

## Deploy

Hosted on Vercel. `master` is the production branch.

1. Push to GitHub and import the repo at <https://vercel.com/new>. Take the
   settings from `vercel.json` — do not let the dashboard override them.
2. In **Project Settings → Environment Variables**, set for Production (and
   Preview, if you want branch deploys to fetch real leads):
   - `GOOGLE_PLACES_API_KEY` — your Places API (New) key.
   - `APP_PASSPHRASE` — the passphrase that unlocks live lead-fetching.
   - `TABC_APP_TOKEN` — optional; raises the TABC dataset rate limit.
3. Visit your site. Demo mode is at `/?demo=1`; live mode is the default and
   prompts for the passphrase (stored in your browser after the first entry).

Push to `master` to redeploy after editing `config.json`.

There is deliberately no `dev` npm script. `vercel dev` runs the project's own
dev command when one exists, so a script of `"dev": "vercel dev"` makes the CLI
invoke itself and exit 1 on a recursion guard. Call it directly.

### Why `vercel.json` pins things it looks like it should not need

`framework` is pinned to `null` on purpose. This repo has no framework —
`public/` is static and all the logic is in one function — but root
`config.json` is *also* Hugo's config filename, so framework auto-detection can
decide this is a Hugo site and run a build that does not exist. The same false
positive broke every build on the previous host. `outputDirectory` is stated for
the same reason: say what this is, rather than letting it be guessed.

`maxDuration` is 60s because a live run fans out across the Places type search,
one Text Search call per specialty query, the TABC dataset, and the enrichment
scrape. The default 10s is not enough for a wide radius.

## Verticals

Every niche is one pack file in `lib/verticals/`. A pack holds everything the
engine knows about that niche: Google place types and Text Search phrasings,
name keywords that verify a result, chains to drop, the management software
that bundles payments, customer-financing widgets, high-ticket keywords, who to
ask for, and the inputs for its email copy.

Niches with deep packs: auto repair, dentists, med spas, HVAC, home remodeling,
pest control. The original broad verticals (restaurants, bars, salons, and so
on) are lighter packs in `lib/verticals/legacy.js`.

Google has no place type for HVAC, pest control, or remodeling, so those are
found by Text Search alone and a result only counts when its name says what it
is. Med spas get the same name check on every result, because Google files them
under spa, skin care, medical clinic, and more.

To add a niche: copy a pack, edit it, list it in `lib/verticals/index.js`, then
run `npm run sync-verticals` so the dashboard picker sees it. `npm test`
validates every pack and fails if the picker list is out of date.

## Markets

A run targets one city and state. The API geocodes it, searches around it, and
passes the city into the copy ("around Katy"). The state decides the card-rule
line in the copy: Texas names its surcharge ban, other states get a general
note, and every state is pitched as a cash discount. TABC new-license leads are
pulled only for Texas runs of bars or restaurants, scoped to the market's
county.

## Call desk and saved leads

Every live search is saved to a Supabase database, one row per Google listing,
so a business is never added twice. A new run adds new businesses and refreshes
the score and signals on ones already saved; it never changes their tab, call
status, notes or callback.

- **Sidebar:** Today, All leads, New this week, then one tab per vertical.
- **Today** is the morning list and the tab the desk opens on: every callback
  due, then the best leads you have not called yet — Hot, then Warm, then new
  this week — filling up to the daily conversation goal. Callbacks are never
  cut; a heavy callback day runs past the goal rather than hiding one.
  The list is composed once a day and then frozen, so working a lead strikes
  it through in place instead of reshuffling the sheet under you. It composes
  on the first request of the day, whichever tab you land on, and rolls over
  by itself at midnight Central. There is no filter row on it: a composed list
  crossed with a filter is neither.
- **Outcomes:** No answer and Left voicemail keep a lead on the call list.
  Talked, Meeting set and Not a fit move it to Worked. Do not contact hides it for good.
- **Conversations today:** Talked, Meeting set, Statement received, Not a fit and Do not contact count
  toward the daily goal (`desk.conversation_goal` in `config.json`, 40). The day
  rolls over at midnight Central.
- **Copy for tracker:** copies today's conversations as rows lined up with the
  Visits tab of the MPG tracker (Visit date through Merchant boarded). Paste into
  the first empty row.

Setup: create a Supabase project, run `supabase/schema.sql` in its SQL editor,
then set `SUPABASE_URL` and `SUPABASE_SERVICE_KEY` (the service_role key) in
Vercel and redeploy. Without them, searches still work but nothing is kept.

Re-run `supabase/schema.sql` after pulling a change that touches it — every
statement in it checks before it creates, so running it again is safe and is
how an existing database picks up a new column or table. The Today tab needs
the `leads.today_on` column it adds, and saved views need the `saved_views`
table; without them the tab comes back empty and views cannot be kept.

## Phone repair: the walk-in route

Phone repair is worked on foot, so it has its own way in and its own daily
list. It is kept off the Today call list.

- **Territory:** twelve ZIPs west of Houston, grouped into four zones
  (`phone_repair` in `config.json`). Each weekday covers the next zone in
  order and wraps around; the last route day stored is the pointer.
- **Monthly sweep:** four queries ("phone repair", "cell phone repair",
  "iPhone screen repair", "computer and phone repair") run for every ZIP.
  The search asks Google for place ids only, which is free, and Place Details
  is called only for ids not already stored, plus the top 25 shops by score
  so their review counts stay current. No review text is fetched.
- **Filtered out, with a reason** (`excluded_places`): chains (uBreakiFix and
  Asurion, CPR, Batteries Plus, Apple, Best Buy, Walmart, corporate AT&T,
  T-Mobile and Verizon stores), duplicates by place id or by phone plus
  street, listings outside the ZIPs, and closed shops. An excluded listing is
  never looked up again. Carrier dealers (Cricket, Metro, Boost) are kept and
  flagged "Check".
- **Score** (0 to 100, weights in `weights.displacement_profiles.phone_repair`):
  review count, a small boost at 4.0 stars and up, open by 10 AM on weekdays,
  Square or Clover on the site (flagged), repair software with payments built
  in such as RepairDesk, RepairShopr or CellSmart (flagged, penalized), and
  new this month. No website is neutral.
- **Owner:** from the Texas Comptroller's sales tax permit open data when the
  permit sits at the shop's address and shares a word with its name. A sole
  proprietor's permit names the owner; an LLC's names only the company, so the
  owner is left blank to fill in at the counter. Nothing is guessed.
- **Today's Route** (sidebar): up to 20 shops in the day's zone, new or due a
  come-back, best score first, in nearest-neighbor order. Each stop shows its
  number, address, phone, score, flags and owner, with buttons for Talked,
  Statement received, Come back (asks for a date), Not a fit and Do not
  contact. Talked and Statement received count as conversations; Statements
  is a filter on every tab. The Maps buttons split the route into legs of ten
  stops, the most one Google link holds. Export CSV downloads the stops.
- **Walk-in script:** a free statement audit framed in dollars a year, no
  savings promised before the statement is read, and dual pricing or a cash
  discount only, never surcharging. Under thirty seconds aloud.

The start point. `ROUTE_START_LAT` and `ROUTE_START_LNG` only choose the first
stop. They appear in no page, link, CSV or log: the first Maps link has no
origin, so Google starts from wherever your phone is. Set them without ever
writing the address down:

```powershell
npm run phone-repair -- set-start
```

Type the address, press Enter, then Ctrl+Z and Enter. It is sent to Google's
Geocoding API and only the coordinates are kept, in `.env`.

Schedules (`vercel.json`, Vercel Cron, set `CRON_SECRET` in Vercel):

- Weekdays 12:30 UTC (7:30 AM Central in summer, 6:30 in winter): build the
  day's route. The route is also built the first time it is opened, so a
  missed run costs nothing.
- Days 1 to 5 of each month, 11:00 UTC: the sweep. Each run has 45 seconds,
  saves what it finished, and the next picks up the rest; once a month is
  done the remaining runs do nothing.

The first sweep of a territory is too big for one cron run. Run it from your
machine, where it has no time limit:

```powershell
npm run phone-repair -- refresh
```

Setup needs `supabase/schema.sql` re-run first: it adds `zip`, `lat`, `lng`
and `flags` to `leads`, the `excluded_places`, `route_days` and `jobs` tables,
and the two new outcomes.

## Using the dashboard

- **Score readout** (left of each card) is color-coded: red = Hot, amber = Warm,
  grey = Cold. Leads below your target score sit under the divider.
- **Track tag** (right) shows the play: **Displacement** (established, likely
  unhappy incumbent — "switch & save" angle) or **Greenfield** (brand-new, no
  processor yet — "set up right" angle).
- **Why chips** show exactly which signals fired. Copper-tinted chips are the
  pain/opportunity signals; check them before you dial.
- **Outreach** opens the receipt-style panel with a 4-touch sequence (Email 1,
  Email 2, SMS, Voicemail). Each has a **Copy** button. The angle is chosen
  automatically by track — Displacement leads never get "switch," Greenfield
  leads never get told to switch from a processor they don't have.
- On a vertical's tab, filter by To call / Hot / Warm / New / Worked, narrow
  to businesses open right now, and search by name, address or note. Today and
  the other composed tabs carry their own order and take no filter.
- **Filters** opens the facet panel: track, a detected processor, financing,
  confidence, never called, not touched in 7/14/30 days, has phone, no
  website, a score range, market, and source. Facets stack — they are ANDed
  with each other and ORed within one, so Displacement *or* Greenfield, but
  track *and* no website. Each option carries the count you would get by
  picking it, computed with its own facet relaxed. Whatever is on shows as a
  removable chip under the toolbar.
- **Save as view** keeps the current filter, facets and open-now toggle under
  a name. Views are pills above the toolbar: click to apply, × to delete.
  They live in the database, so one built at the desk is there on the phone,
  and saving over a name replaces that view rather than adding a second.

## Tests

```bash
npm test                 # node --test
```

## How scoring works (short version)

Each merchant is gated by vertical (in-ICP or out), classified into a track, then
scored 0–100 within that track:

- **Displacement:** rating-based dissatisfaction (heaviest, most reliable),
  capped review-keyword pain signals, tech gaps (no website / cash-only), a
  volume proxy, and a processor fingerprint.
- **Greenfield:** recency (newer = higher, no contract lock-in), volume potential
  by vertical, and setup-gap signals.

Service niches (dentists, med spas, HVAC, remodeling, pest control) use the
`service` profile in `weights.displacement_profiles`. Those businesses mostly
hold 4.7 stars and up, so a bad rating rarely fires; the profile shifts weight
onto bundled software, customer financing, high-ticket work, and review volume.
Restaurants, auto repair, and the other broad verticals use the base weights.

Buckets: Hot ≥ 70, Warm 40–69, Cold < 40. Tune all weights in `config.json`.

## Notes / limitations

- SMS and voicemail are **generate-only** — you send them. No automated sending.
- Every generated email carries a CAN-SPAM footer (address + opt-out) from config.
- **Auto repair is a first-class vertical** (`auto_repair`), separate from the
  generic `auto` bucket that still holds car washes and parts stores. It gets a
  second discovery pass: after the `car_repair` type search, a set of specialty
  Text Search queries (transmission, European, diesel, collision, brake, tire
  and lube) pulls the high-ticket independents that a bare type search ranks
  below the chains. Text Search is not type-constrained, so every result is
  re-checked against the vertical's own type list before it counts — a "brake
  shop" query otherwise returns dealerships. Set `textSearch: false` on
  `fetchAllVerticals` to skip the sweep. See
  `docs/superpowers/specs/2026-09-07-auto-repair-vertical-design.md`.
- **Shop-management software outranks a POS fingerprint.** Tekmetric,
  Shopmonkey, Shop-Ware, AutoLeap, Protractor and Mitchell 1 bundle their own
  payments, so a shop running one took a rate it never shopped — usually a
  default to replace rather than a relationship to displace. These score in
  their own `integrated_software` tier, above `card_present`. The platform name
  is safe to say in an email because it is a fact about their software; a
  fingerprinted *processor* is a guess and the copy never names one.
- **High-ticket proxies are proxies.** Specialty keywords and a posted labor
  rate read from reviews nudge the ranking (8 points against a 100+ scale) so
  you know which of two similar shops is worth the drive. They are never quoted
  to a merchant. The number that goes in front of an owner comes off their
  statement.
- **The auto copy holds three rules, and the tests enforce them:** the
  Visa/Mastercard settlement is described as pending, never as done (preliminary
  approval June 2026, fairness hearing November 2026, appeals expected); in
  Texas it is dual pricing and cash discount, never surcharging (§604A.0021 is
  still on the books and *Rowell* only protects its named plaintiffs); and no
  savings figure is promised before a statement is read.
- **Processor badge = confirmed incumbent, best-effort.** When a lead's site
  exposes a known payment SDK/fingerprint (Square, Clover, Toast, Stripe, …) it is
  a high-confidence Displacement signal shown as a copper "why" chip. False
  negatives are common (sites that hide the processor, or use one we can't see
  from the front end); a *missing* badge is not proof of no processor.
- **TABC greenfield = confirmed new alcohol license.** New bars/restaurants pulled
  from the Texas open-data TABC feed (dataset `7hf9-qc9f`, "TABC License
  Information") are genuinely newly licensed; "no processor yet" is still
  *inferred*. Only **on-premise** license types are kept (MB/BE → bar,
  BG/RM → restaurant); off-premise retail permits (BQ/Q — convenience, grocery,
  package stores) are excluded as out-of-ICP. TABC is filtered by county, so
  results may fall slightly outside your exact search radius.
- **Owner enrichment = best-effort.** Names/emails are scraped from the lead's own
  About/Team/Contact pages and may be missing or wrong; they are surfaced for you
  to contact manually — still generate-only.
- Scraping honors robots.txt, sends an identifying User-Agent, and only fetches a
  couple of shallow pages per site. Any source that is disabled, down, or slow is
  skipped — the lead still scores on Places data alone.
- Yelp review scanning is **not** integrated: there is no ToS-compliant way to get
  full review text (the Fusion API returns only short excerpts).
- The tool can't see a merchant's actual processor contract end-date — the score
  predicts switch-likelihood, not a guaranteed opening.
- **Not legal advice.** Confirm you may lawfully contact a business before outreach.

## Layout

```
config.json                  settings: search area, verticals, weights, personal/CAN-SPAM
vercel.json                  static output dir, framework pin, function timeout
api/
  leads.js                   the search endpoint: fetch → score → campaigns
  desk.js                    saved leads, outcomes, the daily count, the tracker export
  route.js                   Today's Route: stops, Maps links, CSV, owner by hand
  cron.js                    scheduled jobs: the weekday route, the monthly sweep
lib/
  pipeline.js                dedupe, chain filter, enrich, score → display rows
  scoring.js                 two-track scoring engine
  campaigns.js               track-aware copy generator + per-vertical overrides
  fetcher.js                 Places Nearby + Text Search, parsing, dedupe, demo loader
  processors.js              processor/POS + shop-management fingerprint detection
  tabc.js                    TABC new-license greenfield source
  chains.js                  known-chain disqualifier (name + domain)
  enrich.js                  owner/decision-maker scrape
  geocode.js                 address → lat,lng; city/state → market and county
  verticals/                 one pack per niche + registry (index.js) + keyword matching
  http.js                    robots-aware fetch, timeouts, global budget
  config.js                  config loader (secrets from env)
  territory.js               ZIPs, zones and the weekday zone rotation
  route.js                   stop selection, nearest-neighbor order, Maps links, CSV
  route-day.js               one weekday's route: compose, store, show
  phone-repair.js            chain rules, dedupe, hours, flags and score for phone repair
  phone-repair-refresh.js    the monthly territory sweep
  phone-repair-store.js      Supabase side of the route and the sweep
  phone-repair-live.js       the real Google, website and permit calls for the sweep
  places.js                  ids-only Text Search and Place Details
  comptroller.js             owner names from Texas sales tax permits
  demo-route.js              made-up shops for the route demo
  models.js                  Business / ScoredLead factories
public/
  index.html                 UI shell
  dashboard.css              styles
  dashboard.js               client rendering, filter/sort/copy
  today.js                   the Today list: what it holds and in what order
  route-view.js              Today's Route labels and small pure helpers
  facets.js                  the filter facets and the pure logic that applies them
  desk-view.js               pure view logic: which leads a tab shows, how a row reads
  research.js                "who to ask for" deep links
  csv.js                     leads → CSV export
  config.json                display-only mirror of config.json
  verticals.json             picker list, generated by npm run sync-verticals
  demo_places.json           bundled demo data
scripts/sync-verticals.js    regenerates public/verticals.json from the registry
scripts/phone-repair.js      sweep, route and set-start from the command line
test/                        node --test suite
docs/superpowers/            design specs + implementation plans
```
