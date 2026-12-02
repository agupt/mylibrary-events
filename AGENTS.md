<!-- BEGIN:nextjs-agent-rules -->
# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` before writing any code. Heed deprecation notices.
<!-- END:nextjs-agent-rules -->

# Library Storytime

Next.js app for finding kids' storytime events at US public libraries. Users enter a city or zip code (nationwide), get matched to a home library plus nearby branches from the real IMLS directory, and browse live event calendars filtered by age group, event type, and library.

## Commands

- `npm run dev` — dev server (Turbopack)
- `npm run build` — production build (includes type checking)
- `npm run start` — serve the production build
- `npm run lint` — ESLint
- `npm run typecheck` — `tsc --noEmit`
- `npm test` — run all Vitest tests once (`test:watch`, `test:coverage` also available; 80% thresholds enforced on `src/lib/`)
- Single test file: `npx vitest run src/lib/__tests__/locate.test.ts`
- `npm run data:import` — regenerate both datasets below from their upstream sources

## Architecture

Data flows: **query → location match (real geo data) → library set (real IMLS directory) → event calendar (live vendor feeds) → client-side filters**.

### Real datasets (generated, committed)

`src/lib/data/generated/` holds two JSON files produced by `scripts/`; regenerate with `npm run data:import` (each script also accepts `--source` for a local copy):

- `libraries.json` (~17k records) — from the **IMLS Public Libraries Survey FY2022** outlet file (`scripts/importImlsLibraries.mjs`): every US central/branch library with name, system, address, city/state/zip, coordinates. Validated with zod at import time (the trust boundary is the import script, not the runtime loader).
- `zips.json` (~41k records) — from the **GeoNames US postal dataset** (`scripts/importZipCodes.mjs`): zip → lat/lng/city/state.

IMLS carries no website URLs, so `src/lib/data/systemWebsites.ts` is a hand-maintained overlay keyed by IMLS system key (FSCSKEY, e.g. `CA0081` = Oakland); `data/directory.ts` merges it into `Library.websiteUrl` at load. Loaders in `data/directory.ts` / `data/zipLookup.ts` are server-only (fs reads, cached per process).

### Location matching (`src/lib/locate.ts`)

Zip → `zips.json`; city → a city-centroid index derived from `zips.json`, supporting `"City, ST"`. Bare city names that exist in several states return `status: "ambiguous"` with suggestions ordered by city size (zip count as population proxy — this is why "portland" suggests OR before the tiny Portlands). Home library = nearest library in the matched city+state (falls back to nearest overall); nearby = top 5 by haversine distance (`geo.ts`). Deps are injectable (`LocateDeps`) so tests use fixtures, not the 17k-row dataset.

### Events (`src/lib/events/`)

There is **no universal API for library event calendars** (vendors: BiblioCommons, LibCal, Communico, Evanced). Everything hangs off the `EventProvider` interface (`eventProvider.ts`):

- **Runtime**: `bibliocommons/` — parses BiblioCommons events RSS (`parseFeed.ts`, fast-xml-parser), maps vendor audience labels ("Toddlers", "Birth to 5") to age groups and categories/title keywords to event types (`classify.ts`; adult/teen-only events are dropped), and attributes each event to an IMLS outlet by branch zip, then name (`provider.ts`). One feed covers a whole system; feeds are cached in-memory 15 min **by promise, not value** — caching the resolved value caused a stampede where concurrent branch requests double-fetched. `feedRegistry.json` is the single registry (FSCSKEY → entry with `source: verified|discovered`); scripts never mutate verified entries — add hand-verified feeds there with source:"verified". Libraries without a feed are reported via `libraryIdsWithoutFeed` in the events API response and get an honest UI notice.
- **Tests only**: `mockEventProvider.ts` — deterministic seeded calendar (FNV-1a hash of library id → weekly slots). Never wired into runtime. Use `>>>` (unsigned shift) when deriving indexes from hashes — signed `>>` on large hashes produces negative array indexes.

`filterEvents.ts` is a pure AND-semantics filter shared by the events API route and the client — single source of truth for what filters mean.

### HTTP + UI layers

- `src/app/api/` — route handlers validate query params with zod and return the `{ success, data, error }` envelope from `src/lib/apiResponse.ts`. Location ambiguity → 400 with suggestions; unknown → 404.
- `src/components/StorytimeFinder.tsx` — client orchestrator holding all page state; `SearchForm`, `LibraryResults` (renders `websiteUrl` links), `EventFilterBar`, `EventList` are presentational.

Tests live in `src/lib/__tests__/` (fixtures under `fixtures/`); `dataIntegrity.test.ts` intentionally reads the real generated datasets to validate the import pipeline's output. `vitest.config.ts` maps the `@/` alias and enforces coverage thresholds; network wiring modules (`events/index.ts`, `calendarFeeds.ts`) are excluded from coverage and verified by exercising the live app instead.

## Coverage tooling

- `npm run data:discover` — probes library systems for BiblioCommons/LibCal feeds (slug guessing + title verification with an academic-instance filter; throttled — an unthrottled run got the IP 403-blocked by BiblioCommons' WAF). Writes `generated/discoveredFeeds.json`.
- `node scripts/verifyDiscoveredFeeds.mjs` — re-verifies every discovered entry against the live page title and purges false positives; run after tightening guards.
- `npm run coverage` — the coverage harness: classifies all ~17k libraries against the feed registry AND computes the nearest library for **every** zip (grid spatial index, ~250 ms). Writes `generated/coverageStats.json` + `reports/coverage-report-<date>.md`.
- `GET /api/libraries/<id>/analysis` — per-library coverage + live feed probe (event counts, type/age distribution, feed reachability — a blocked feed reports `feedReachable: false`, never "0 events").
- `/status` — dashboard: stat tiles, Albers-projected US dot map (`albersProjection.ts`, dots colored by coverage status; AK/HI noted, not mapped), vendor/state tables. Server-rendered, `force-dynamic`.

Feed registry semantics: `active` = URL verified and serving events; `detected` = vendor platform identified but needs manual config (usually a LibCal calendar id). LibCal discovery caveat: LibCal is dominated by universities — any slug match must pass the academic-marker title check or it's a false positive (Trinity County vs Trinity University).

## LibCal activation pipeline

`npm run data:activate` (scripts/activateLibcalFeeds.mjs) promotes detected LibCal systems to active without a browser. The extraction pattern (learned via Chrome DevTools on denverlibrary.libcal.com): homepage → `/calendar/<name>` links → each calendar page embeds its id in an RSS autodiscovery `<link>` (`rss.php?iid=N&cid=N`) and `<body id="calendar_<cid>">`. **Use the RSS month feed (`rss.php?m=month&cid=N`), never `ical_subscribe.php`** — the ICS export is capped at 500 events from the past (a busy system's ICS is 100% stale), while RSS month is upcoming-oriented and carries structured `libcal:audience` ("Children Ages 0-5" → numeric-range age mapping in `classify.ts#ageGroupsFromRange`) and `libcal:campus` (branch attribution; "Central/Main Library" maps to the `-002` outlet per IMLS FSCS convention). LibCal RSS has no cancelled flag — staff prefix titles with "CANCELLED", which the provider filters. Slug collisions (same instance claimed by same-named systems in different states, e.g. Houston TX vs Houston County GA) are auto-demoted to detected — never trust a multi-claimant activation.

## Domain-first discovery + decision-tree coverage

The IMLS dataset has no web addresses — the root cause of low discovery recall. The pipeline is now domain-first:

1. `npm run data:domains` (findDomains.mjs) — web search (DuckDuckGo HTML, throttled) → `generated/domains.json`. 100% hit rate on the top 150 systems.
2. `npm run data:platforms` (detectPlatforms.mjs) — fetches each system's REAL site, fingerprints vendor links (BiblioCommons/LibCal/Communico/Evanced/Assabet/EventKeeper/Localist/LibraryMarket), and activates feeds where an adapter exists. Own-domain links make identity checks unnecessary (provenance beats title matching).
3. `npm run data:communico` (activateCommunicoFeeds.mjs) — probes attend hosts (attend.<domain>, events.<domain>, own domain).

The Communico adapter (`src/lib/events/communico/provider.ts`) uses the unauthenticated `eeventcaldata` JSON endpoint (found via Chrome DevTools network inspection on attend.cuyahogalibrary.org): structured ages, branch names, wall-clock times. Vendor age labels are authoritative even when a title suggests otherwise.

Coverage is reported as a DECISION TREE (per Amool's direction): every system sits on exactly one branch (`serving`, `calendar-id-needed`, `adapter-needed:<vendor>`, `no-platform-found`, `domain-unknown-probed`, `never-probed`, …) and each branch names the human/engineering action that unblocks it — see `stageForSystem()` in coverageHarness.mjs, the report's "Pipeline decision tree" section, and the /status page table. State unknowns as unknowns: never assert what unprobed systems do.

## Metro custom-platform findings (2026-07-12 DevTools sessions)

- **Brooklyn (NY0004)**: custom Drupal+Solr — adapter `src/lib/events/custom/bklynProvider.ts`. API: `discover.bklynlibrary.org/api/search/v2.php?event=true&eventdate=MM-DD-YYYY&eventage=A||B&pagination=N` (requires browser UA + Referer; fixed 20 groups/page; age field `ts_event_age` values: "Birth to Five Years", "Kids", "Teens & Young Adults", "Adults", "Older Adults"). **2026-12-01:** the old `/api/search/index.php` now returns HTTP 200 `{"error": "no connection"}`; the SPA bundle's `searchAPI` setting points at `v2.php` (same query string; fields renamed `ts_event_age`, `tm_event_tags`, `ss_item_id`). The parser now THROWS on an error-shaped body (SWR keeps the last good copy; /analysis reports unreachable). ~40 kid events/day system-wide → ~55 pages for 30 days; blind-paginate until a short page.
- **LA County (CA0062)**: Communico on `visit.lacountylibrary.org` (not `attend.*`) — config-only, existing adapter. Activation script now probes `visit.<domain>` too.
- **NYPL (NY0778)**: ~~needs-scraper (SSR + Imperva; served from a daily Playwright snapshot)~~ — SUPERSEDED 2026-11-30. `drupal.nypl.org` JSON:API is still stale (2022) + beta test data — NOT the source. SOLVED — adapter `src/lib/events/custom/nyplProvider.ts` (endpoint found by Amool via DevTools). The nypl.org/events page is a Next.js app that calls an unwalled public GraphQL API: POST `scout.nypl.org/api/graphql` `CalendarEventList(adminFilters:{}, userQueryString)` (no WAF, bot UA fine; only `www.nypl.org` HTML is Imperva). `userQueryString` mirrors the /events URL query (read from the page bundle; filter ids from the `CalendarFilters` query): `event_starting_range=<unix s of NY midnight>` ("on or after" — **the only date bound, no end param**), `audience=kids` (coarse vendor "Children" audience: ~4k future items vs ~9k unfiltered; `audience_interest=<ids>` joined by `%7C` is the finer facet — 1447 Children ⊃ 1448–1451 ranges, 1452 Families), `page=N` (1-based, omitted for 1). Page size fixed at 24 (`limit`/`items_per_page`/adminFilters ignored; introspection disabled). Results sort by start, so pagination stops at a short page OR when a page's last item passes the window end; `MAX_PAGES=130` logged cap; 4-way concurrent batches. 14 days ≈ 58 pages. `timeStart`/`timeEnd` are unix-second strings → projected to America/New_York. Per-event `audienceInterest` labels are authoritative ("Infant (0-18 months)" etc. → `ageGroupsFromRange`; Families → +all-ages; teen/adult-only → drop; generic "Children"/"Parents/Caregivers" → title inference, never dropped). Branch: location name, then `/locations/<slug>`, with ordinal suffixes folded (IMLS "58 Street Branch Library" vs NYPL "58th Street Library"); online events (no branch) and any location matching no IMLS outlet are dropped. Verified live 2026-11-30 (14d): 60 requests/refresh (~16 s cold, then cached system-wide), 1,368 kid events across 85 outlets, 1,399/1,399 in-person events attributed (100%), 6 online dropped, results strictly start-ordered across pages. Registry URL carries `?query={__typename}` because a bare GET of the endpoint is 400 and `/analysis` reachability uses GET. Sandbox note: the local sandbox proxy truncates these responses (IncompleteRead) — probe with the sandbox off.
- **Queens (NY0562)**: needs-scraper. Server-rendered behind F5 WAF ("Request Rejected" on API paths).
- **Philadelphia (PA0385)**: needs-scraper. Cloudflare 403s all non-browser clients; clean URL taxonomy (`/calendar/age/<x>`, `/calendar/event/<id>`) once past CF.
- **San Francisco (CA0114)**: SOLVED — adapter `src/lib/events/custom/sfplProvider.ts` (found by Amool, 2026-07-16). Drupal `views/ajax?view_name=events&date-end-after=MM/DD/YYYY&page=N` returns AJAX commands; the `insert` command's `data` is rendered teaser HTML (25/page). The `ajax_page_state[libraries]` token is REQUIRED (stripped → 500), scraped fresh from the `/events` page's inline `drupalSettings` per load. Times come from each teaser's `<time datetime="START/END">` attribute (ISO with offset; offset dropped → floating local). **2026-11 breakage:** SFPL replaced the old `<span class="date-display-range">` (text only, no AM/PM, parsed with a 9–11 AM / 12–8 PM heuristic) with `<time>`, which silently zeroed the adapter (feed 200, 0 events); the visible text still lacks AM/PM, so never parse it. Branch from `/locations/<slug>`, resolved against ALL system outlets (exact normalized name first — `parkside`≠Park, `mission-bay`≠Mission) before filtering to the requested ones; bookmobile/outreach slugs are dropped. Audience labels ("Babies, Toddlers or Preschoolers", "Elementary School Age", "Families", "All Ages") → age groups; the single-select `field_event_audience_target_id` filter exists (26 Babies/Toddlers/Preschoolers, 27 Elementary, 28 Families, 29 Middle School, 1082 All Ages, 25 Adults, 30 Teens) but is unused. **Known gap:** `MAX_PAGES=8` (200 events, all audiences) reaches only ~7–8 days ahead (~1,900 future events system-wide), so a 14-day window is truncated.
- **San Jose (CA0115)** & **Hayward (CA0044)**: config-only. SJPL is BiblioCommons (`sjpl.bibliocommons.com/events/rss/all`); Hayward is LibraryCalendar iCal (`hayward.librarycalendar.com/events/feed/ical`, address-based branch attribution). Both use existing adapters — no code.
- **Alameda Free Library (CA0002)**: `mylibrary.digital` platform behind Cloudflare's JS challenge (app 403s non-browsers) — adapter `src/lib/events/custom/myLibraryDigitalProvider.ts` (found by Amool, 2026-07-16). Escape hatch: the `/rss` endpoint is CF-exempt (like FLP). Event date/time lives in the description HTML ("Date/Time: Fri, 17 Jul 2026, 10:30am - 11:00am"), NOT pubDate; no branch field → main outlet. Subdomain-per-library (`<slug>.events.mylibrary.digital`), reusable. The POST `/update` API needs a per-browser `cf_clearance` cookie — don't bother, use /rss.
- **Menlo Park (CA0067)**: OpenCities — adapter `src/lib/events/custom/openCitiesProvider.ts`. POST `/ocapi/calendars/getcalendaritems` {Ids,StartDate,EndDate}; libraries split into audience calendars, target the children's GUID (stored as `?calendars=` on the registry URL).
- **Monterey County (CA0073)**: shared county "GetEventsByDay" calendar — adapter `src/lib/events/custom/govCalProvider.ts` (found by Amool, 2026-07-16). POST `/api/events/GetEventsByDay/<Instance>` with `search:"labels:MCFL"` to filter to the library department; `DateStart` is floating local (the trailing Z is bogus — `StartUTC` is the real instant), `AllDay` flag honored, branch from the "<Branch> - <Title>" name prefix. Registry URL carries `?ppid=&label=&lat=&lng=`.
- **ICS recurrence**: `parseIcs` now surfaces `rrule`/`exdates` and the ICS provider expands them via `src/lib/events/recurrence.ts` (Benicia's Solspace feed anchored weekly/monthly storytimes years back — 0 events without expansion). Applies to every ICS system.
- **Sunnyvale (CA0143)**: SOLVED — config-only, existing LibCal RSS adapter (2026-07-16). The old "events live in BiblioCommons v2/search JSON API" hypothesis was WRONG: BiblioCommons' events feature is *disabled* for Sunnyvale (`gateway.bibliocommons.com/v2/libraries/sunnyvale/events` → 403 "Events feature is not available"; the catalog SPA reports `events.enabled=false`; `/events/rss/all` is a valid but empty feed). The real source is `sunnyvale.libcal.com/rss.php?m=month&cid=13025` — the system was already registered as libcal/detected "needs calendar id". Exposed a real bug: single-outlet systems tag `libcal:campus` with a *department* ("Youth Services"), which matched no branch and so the provider's `hasCampusData && !branch → drop` guard discarded every event. Fix: `createLibcalRssProvider` now takes `outletCountForSystem`; single-outlet systems skip the campus-mismatch drop (a lone outlet has no branch ambiguity). Also filters `STAFF ONLY`-prefixed internal events like it already filters `CANCELLED`.
- **Not yet solved**: Los Gatos (CA0164) LibCal instance has events on-page but every `rss.php?cid=` returns empty — needs the real serving calendar id.
- **Redwood City (CA0101)**: CivicPlus municipal site — adapter `src/lib/events/custom/civicPlusProvider.ts` (found by Amool, 2026-07-16). Per-category RSS at `/Home/Components/RssFeeds/RssFeed/View?id=N`; enumerate ids to find the library one (RWC id=4 "Library Feed"; id=1 is the whole city). Items carry structured `<eventStartDate>M/D/YYYY h:mm:ss AM/PM</eventStartDate>` (clean, no heuristic); no age/location fields, so age is text-inferred and branch comes from an "@ &lt;Branch&gt;" title suffix. Reusable for other CivicPlus cities.
- **Keller (TX0120)**: SOLVED — **whofi** platform, adapter `src/lib/events/custom/whofiProvider.ts` (curl found by Amool, 2026-07-18). Was tagged needs-scraper (Granicus) — wrong; the real source is a clean unauthenticated JSON API at `<slug>.whofi.com/calendar/fetch_calendar_events?start=<iso>&end=<iso>` (Keller slug `keller-tx`). Forgiving: date-only params work, no tz offset, no WAF (bot UA gets full data). Only current+next month is published, so a wide window still returns whatever exists. Each event carries a **structured `age` label** ("Children (Ages 0-5)", "Young Adult (Ages 12-18)", "Adult (Ages 19+)", "General Interest") that is authoritative — 3-way age decision: numeric range → `ageGroupsFromRange`; explicit adult label → drop; empty/"General Interest" → `inferAgeGroupsFromText`. `start`/`end` are floating local wall-clock ("2026-09-05 16:00:00", no offset) so no tz projection. Branch via `location_name` → `namesOverlap` → main-fallback (Keller is single-outlet). Subdomain-per-library, so **reusable — future whofi libraries are config-only**. Verified live: 45 kid events → TX0120-002.
- **Los Angeles Public Library (CA0063)**: SOLVED — Drupal events search HTML scraper, adapter `src/lib/events/custom/laplProvider.ts` (curl found by Amool, 2026-07-18). 73 branches. No JSON/ICS surface exists (`_format=json`→406, JSON:API→404, no ICS/RSS/JSON-LD), but `/events/search` serves fine to a browser UA over plain HTTP (no Imperva/F5 wall) — so it's a **live server-side scraper, not a snapshot**. Each `c-teaser-standard--event` teaser carries title+slug, date (M/D/YYYY), time (with AM/PM — no heuristic), and branch (`__location` → `namesOverlap`, 62/73 attributed) — but **NOT audience**. So the age signal is in the QUERY, not the HTML: fetch once per kid-audience (`1555` Babies&Toddlers→baby,toddler; `1556` Kids→preschool,school-age; `2976` All Ages→all-ages), tag every result with that audience's groups, then **dedup across audiences by slug+startTime and UNION the age groups** (an event in both Babies and Kids ends up baby..school-age). **SYSTEM-WIDE by design** (not per-branch): one shared, day-quantized, SWR-cached fetch amortizes across all users — per-branch would fragment the cache and multiply against the always-in-scope rule. **Teens (`1557`) intentionally excluded** — app has no teen age group (see repeated Reddit asks; deferred). **Pagination gotcha (silent-under-fetch trap):** LAPL only renders its numbered pager when `search=/branch=/proximity[]` params are present; with a minimal URL the pager is absent but `&page=N` still works — trusting the pager silently returned 58 events instead of 379. Fix: **blind batched pagination** — page until a page returns <24 teasers, `PAGE_CONCURRENCY=5`, `MAX_PAGES_PER_AUDIENCE=15` cap (logged). Verified live: **379 kid events / 62 branches / 14d**.
- **San Bernardino County (CA0109)**: RESTORED — WordPress "The Events Calendar" (Tribe) REST adapter `src/lib/events/custom/tribeRestProvider.ts`, vendor `tribe` (2026-11-27). The `?post_type=tribe_events&ical=1` export the entry used now returns a *deliberate* custom 403 on every `?ical=1` path, while `/wp-json/tribe/events/v1/events?per_page=50&start_date=&end_date=` is open (browser UA). Response `{events, total, total_pages, next_rest_url}`; each event has `start_date` as floating wall-clock in its own `timezone` (used as-is; `utc_start_date` is only projected through `timezone` when `start_date` is missing), `venue {venue, zip}` (empty venue serializes as `[]`), audience `categories` ("Library Beginners (0-5 years)", "Kids Zone (6-11 years)", "Families (all ages)", "Seniors (65+)", "Adults (18+)") and topical `tags`. Age: per-label `mapAudiencesToAgeGroups` (vendor labels authoritative); only-adult/teen/senior labels → drop; no/topical labels → text inference. Branch: zip (unique wins; shared zip → name tie-break) then exact-normalized name then `namesOverlap`, resolved against ALL system outlets, then filtered to requested; off-site venue → dropped, no venue → main outlet. Pagination follows same-origin `next_rest_url` to a 30-page cap (logged), warns when parsed < `total`, and a failed page fails the whole load so the cache serves last-known-good instead of a truncated list. Reusable: 58 other registry entries still use the tribe iCal export (which often caps at 30 items) — migrate them to `tribe` config-only after probing their REST endpoint. Verified live: 194 kid events / 28 of 32 outlets / 14d.

Pattern for future metros: open the events page in Chrome DevTools, filter network to xhr/fetch, replicate the data call with curl, verify shape, then adapter (JSON API) or config (known vendor on odd subdomain) or needs-scraper (bot-walled SSR). For paginated HTML scrapers, NEVER trust the rendered pager — blind-paginate until a short page (a missing/quirky pager silently truncates and the wrong count looks plausible).

## Development rules (established by Amool, 2026-07-13)

**Before building any feature: analyze its impact on the complete website, discuss assumptions, then edit.**

1. **Impact analysis first.** Map what the feature touches across the whole
   system — data model, UI, API, coverage pipeline, scripts, docs, ops/cron —
   and write it down before changing code.
2. **Surface assumptions for discussion.** Anything assumed (trust levels,
   data freshness, who consumes a field) gets stated explicitly and agreed
   on, not silently embedded in an implementation.
3. **One source of truth per fact.** Features built at different times must
   not diverge in data model. If new data overlaps an existing concept,
   extend the existing model; overrides express trust tiers
   (hand-verified > machine-derived), never parallel stores.

Origin: website links (UI) and searched domains (pipeline) were built days
apart as two disconnected stores of the same fact — the app knew domains it
never showed users. Divergence was a process failure, not a trust necessity.

## Growth agent (proposed, not built — 2026-11-23)

Always-on monitor/strategy loop for traffic, SEO/AEO, and scale: deterministic observer → strategist → planner → doer → verifier, with three Amool gates (strategy, plan, PR merge). Design, phase sequence, and decision log: `docs/growth-agent/PLAN.md`. Every observed signal (Self / Frontier / World / Meta rings, with IDs like `S3`, `F9`) is defined in `docs/growth-agent/SIGNALS.md` — add signals there, never ad hoc.
