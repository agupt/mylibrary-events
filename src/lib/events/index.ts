import path from "node:path";
import { getAllLibraries } from "../data/directory";
import type { Library } from "../types";
import { createBiblioCommonsProvider } from "./bibliocommons/provider";
import { activeFeedsByVendor, campusAliasesByVendor, getFeedEntry } from "./calendarFeeds";
import type { DateRange, EventProvider } from "./eventProvider";
import { createCommunicoProvider } from "./communico/provider";
import { createBklynProvider } from "./custom/bklynProvider";
import { createFlpProvider } from "./custom/flpProvider";
import { createSfplProvider } from "./custom/sfplProvider";
import { createCivicPlusProvider } from "./custom/civicPlusProvider";
import { createOpenCitiesProvider } from "./custom/openCitiesProvider";
import { createMyLibraryDigitalProvider } from "./custom/myLibraryDigitalProvider";
import { createGovCalProvider } from "./custom/govCalProvider";
import { createWhofiProvider } from "./custom/whofiProvider";
import { createLaplProvider } from "./custom/laplProvider";
import { createEventsCalendarProvider } from "./custom/eventsCalendarProvider";
import { createTribeRestProvider } from "./custom/tribeRestProvider";
import { createLocalistProvider } from "./custom/localistProvider";
import { createAssabetProvider } from "./custom/assabetProvider";
import { createIcsProvider } from "./libcal/provider";
import { createLibcalRssProvider } from "./libcal/rssProvider";
import { createNyplProvider } from "./custom/nyplProvider";

const FETCH_TIMEOUT_MS = 60_000; // slow vendors (LibraryCalendar ~46s) are tolerable: SWR serves stale instantly while refreshing

// NYPL's API has no end-of-range filter, so one refresh pages ~60 requests
// (14 days) to ~125 (30 days). At the default 15-minute TTL a busy NYC day
// could send thousands of requests; 6 hours caps it at a few hundred, and
// library calendars don't change faster than that.
const NYPL_CACHE_TTL_MS = 6 * 60 * 60 * 1000;

// Brooklyn pages 20 events per request (~55 pages for 30 days); an hour
// keeps a busy day to a few hundred requests instead of thousands.
const BKLYN_CACHE_TTL_MS = 60 * 60 * 1000;

// A browser User-Agent, not a self-identifying bot string. Communico's shared
// libnet.info WAF (and other vendor WAFs) soft-block bot UAs — returning HTTP 200
// with an empty/truncated event array rather than a 403 — which silently zeroed
// out ~160 libnet.info systems in production while local curls (Mozilla UA) passed.
// The vendors' own web UIs issue identical requests; matching their UA is the fix.
const BROWSER_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Safari/605.1.15";

// Disk-persistent feed cache: survives restarts (cold start serves the
// fresh disk copy) and outages (stale copy beats an empty page). On
// serverless, point FEED_CACHE_DIR at /tmp.
const PERSIST_DIR =
  process.env.FEED_CACHE_DIR ?? path.join(process.cwd(), ".cache/feeds");

async function fetchText(
  url: string,
  headers?: Record<string, string>,
): Promise<string> {
  const response = await fetch(url, {
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    headers: headers ?? { "user-agent": BROWSER_UA },
  });
  if (!response.ok) {
    throw new Error(`Feed request failed: HTTP ${response.status} for ${url}`);
  }
  return response.text();
}

/** POST JSON and return the response text (OpenCities calendar API). */
async function postJson(url: string, body: unknown): Promise<string> {
  const origin = new URL(url).origin;
  const response = await fetch(url, {
    method: "POST",
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    headers: {
      "content-type": "application/json; charset=utf-8",
      accept: "application/json",
      origin,
      referer: `${origin}/`,
      "x-requested-with": "XMLHttpRequest",
      "user-agent": BROWSER_UA,
    },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    throw new Error(`POST failed: HTTP ${response.status} for ${url}`);
  }
  return response.text();
}

let librariesById: Map<string, Library> | null = null;

function findLibraryById(id: string): Library | undefined {
  if (librariesById === null) {
    librariesById = new Map(
      getAllLibraries().map((library) => [library.id, library]),
    );
  }
  return librariesById.get(id);
}

let outletsBySystem: Map<string, Library[]> | null = null;

/** Every IMLS outlet of a system (FSCSKEY), for branch-slug resolution. */
function outletsForSystem(systemKey: string): Library[] {
  if (outletsBySystem === null) {
    const grouped = new Map<string, Library[]>();
    for (const library of getAllLibraries()) {
      const key = library.id.split("-")[0];
      grouped.set(key, [...(grouped.get(key) ?? []), library]);
    }
    outletsBySystem = grouped;
  }
  return outletsBySystem.get(systemKey) ?? [];
}

/** How many IMLS outlets a system (FSCSKEY) has — 1 means no branch ambiguity. */
function outletCountForSystem(systemKey: string): number {
  return outletsForSystem(systemKey).length;
}

/**
 * Routes each requested library to its system's vendor adapter
 * (BiblioCommons RSS or LibCal/generic iCal) and merges the results.
 */
function createCompositeProvider(): EventProvider {
  const vendorProviders: Array<{
    provider: EventProvider;
    systemKeys: Set<string>;
  }> = [
    {
      provider: createBiblioCommonsProvider({
        feeds: activeFeedsByVendor("bibliocommons"),
        fetchText,
        findLibraryById,
        persistDir: PERSIST_DIR,
      }),
      systemKeys: new Set(Object.keys(activeFeedsByVendor("bibliocommons"))),
    },
    {
      // LibCal RSS month feeds: structured audiences + branch campus
      provider: createLibcalRssProvider({
        feeds: activeFeedsByVendor("libcal"),
        fetchText,
        findLibraryById,
        outletCountForSystem,
        outletsForSystem,
        campusAliases: campusAliasesByVendor("libcal"),
        persistDir: PERSIST_DIR,
      }),
      systemKeys: new Set(Object.keys(activeFeedsByVendor("libcal"))),
    },
    {
      // Generic iCalendar exports from any other source
      provider: createIcsProvider({
        feeds: activeFeedsByVendor("ical"),
        fetchText,
        findLibraryById,
        persistDir: PERSIST_DIR,
      }),
      systemKeys: new Set(Object.keys(activeFeedsByVendor("ical"))),
    },
    {
      // Communico attend sites (unauthenticated eeventcaldata JSON)
      provider: createCommunicoProvider({
        feeds: activeFeedsByVendor("communico"),
        fetchText,
        findLibraryById,
        persistDir: PERSIST_DIR,
      }),
      systemKeys: new Set(Object.keys(activeFeedsByVendor("communico"))),
    },
    {
      // Brooklyn Public Library's custom Drupal+Solr search API
      provider: createBklynProvider({
        feeds: activeFeedsByVendor("bklyn"),
        fetchText,
        findLibraryById,
        outletsForSystem,
        persistDir: PERSIST_DIR,
        cacheTtlMs: BKLYN_CACHE_TTL_MS,
      }),
      systemKeys: new Set(Object.keys(activeFeedsByVendor("bklyn"))),
    },
    {
      // Free Library of Philadelphia's Cloudflare-exempt RSS endpoint
      provider: createFlpProvider({
        feeds: activeFeedsByVendor("flp"),
        fetchText,
        findLibraryById,
        persistDir: PERSIST_DIR,
      }),
      systemKeys: new Set(Object.keys(activeFeedsByVendor("flp"))),
    },
    {
      // San Francisco Public Library's Drupal events AJAX endpoint
      provider: createSfplProvider({
        feeds: activeFeedsByVendor("sfpl"),
        fetchText,
        findLibraryById,
        outletsForSystem,
        persistDir: PERSIST_DIR,
      }),
      systemKeys: new Set(Object.keys(activeFeedsByVendor("sfpl"))),
    },
    {
      // CivicPlus municipal calendars (library-category RSS)
      provider: createCivicPlusProvider({
        feeds: activeFeedsByVendor("civicplus"),
        fetchText,
        findLibraryById,
        persistDir: PERSIST_DIR,
      }),
      systemKeys: new Set(Object.keys(activeFeedsByVendor("civicplus"))),
    },
    {
      // OpenCities municipal calendars (POST JSON API, children's calendar)
      provider: createOpenCitiesProvider({
        feeds: activeFeedsByVendor("opencities"),
        postJson,
        findLibraryById,
        persistDir: PERSIST_DIR,
      }),
      systemKeys: new Set(Object.keys(activeFeedsByVendor("opencities"))),
    },
    {
      // mylibrary.digital — Cloudflare-exempt /rss (app itself is walled)
      provider: createMyLibraryDigitalProvider({
        feeds: activeFeedsByVendor("mylibrarydigital"),
        fetchText,
        findLibraryById,
        persistDir: PERSIST_DIR,
      }),
      systemKeys: new Set(Object.keys(activeFeedsByVendor("mylibrarydigital"))),
    },
    {
      // County "GetEventsByDay" calendars (POST JSON, per-label filter)
      provider: createGovCalProvider({
        feeds: activeFeedsByVendor("govcal"),
        postJson,
        findLibraryById,
        persistDir: PERSIST_DIR,
      }),
      systemKeys: new Set(Object.keys(activeFeedsByVendor("govcal"))),
    },
    {
      // whofi per-library municipal calendars (structured age labels)
      provider: createWhofiProvider({
        feeds: activeFeedsByVendor("whofi"),
        fetchText,
        findLibraryById,
        persistDir: PERSIST_DIR,
      }),
      systemKeys: new Set(Object.keys(activeFeedsByVendor("whofi"))),
    },
    {
      // Los Angeles Public Library — Drupal events HTML, per-audience search
      provider: createLaplProvider({
        feeds: activeFeedsByVendor("lapl"),
        fetchText,
        findLibraryById,
        persistDir: PERSIST_DIR,
      }),
      systemKeys: new Set(Object.keys(activeFeedsByVendor("lapl"))),
    },
    {
      // eventscalendar.co broker → Google Calendar (color-coded audiences)
      provider: createEventsCalendarProvider({
        feeds: activeFeedsByVendor("eventscalendar"),
        fetchText,
        findLibraryById,
        persistDir: PERSIST_DIR,
      }),
      systemKeys: new Set(Object.keys(activeFeedsByVendor("eventscalendar"))),
    },
    {
      // WordPress "The Events Calendar" REST API (venue + audience categories)
      provider: createTribeRestProvider({
        feeds: activeFeedsByVendor("tribe"),
        fetchText,
        findLibraryById,
        outletsForSystem,
        persistDir: PERSIST_DIR,
      }),
      systemKeys: new Set(Object.keys(activeFeedsByVendor("tribe"))),
    },
    {
      // Localist JSON API (audience filters, venue name + zip)
      provider: createLocalistProvider({
        feeds: activeFeedsByVendor("localist"),
        fetchText,
        findLibraryById,
        outletsForSystem,
        persistDir: PERSIST_DIR,
      }),
      systemKeys: new Set(Object.keys(activeFeedsByVendor("localist"))),
    },
    {
      // Assabet Interactive structured XML export (upcoming-events.exml)
      provider: createAssabetProvider({
        feeds: activeFeedsByVendor("assabet"),
        fetchText,
        findLibraryById,
        outletsForSystem,
        persistDir: PERSIST_DIR,
      }),
      systemKeys: new Set(Object.keys(activeFeedsByVendor("assabet"))),
    },
    {
      // New York Public Library — public GraphQL events API (scout.nypl.org)
      provider: createNyplProvider({
        feeds: activeFeedsByVendor("nypl"),
        postJson,
        findLibraryById,
        outletsForSystem,
        persistDir: PERSIST_DIR,
        cacheTtlMs: NYPL_CACHE_TTL_MS,
      }),
      systemKeys: new Set(Object.keys(activeFeedsByVendor("nypl"))),
    },
  ];

  return {
    async getEvents(libraryIds: string[], range: DateRange) {
      const results = await Promise.all(
        vendorProviders.map(({ provider, systemKeys }) => {
          const ids = libraryIds.filter((id) =>
            systemKeys.has(id.split("-")[0]),
          );
          return ids.length > 0 ? provider.getEvents(ids, range) : [];
        }),
      );
      return results
        .flat()
        .sort(
          (a, b) =>
            new Date(a.startTime).getTime() - new Date(b.startTime).getTime(),
        );
    },
  };
}

let provider: EventProvider | null = null;

/** The app's runtime event provider (live vendor feeds only). */
export function getEventProvider(): EventProvider {
  if (provider === null) {
    provider = createCompositeProvider();
  }
  return provider;
}

/** True if the library's system has an active (fetchable) calendar feed. */
export function hasCalendarFeed(libraryId: string): boolean {
  return getFeedEntry(libraryId.split("-")[0])?.status === "active";
}

/** True if a human verified the library's system publishes no calendar. */
export function publishesNoCalendar(libraryId: string): boolean {
  return getFeedEntry(libraryId.split("-")[0])?.status === "no-calendar";
}
