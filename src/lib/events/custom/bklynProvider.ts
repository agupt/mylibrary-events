import type { Library, StorytimeEvent } from "../../types";
import { bestNameMatch } from "../nameMatch";
import type { DateRange, EventProvider } from "../eventProvider";
import { createFeedCache } from "../feedCache";
import { mapBklynDoc, parseBklynResponse, type BklynDoc } from "./bklynParse";

export { mapBklynDoc, parseBklynResponse, type BklynDoc } from "./bklynParse";

/**
 * Brooklyn Public Library adapter. BPL runs a custom Drupal+Solr search
 * (discover.bklynlibrary.org); the SPA's own API (read from its bundle's
 * `searchAPI` setting, 2026-12-01):
 *
 *   GET /api/search/v2.php?event=true
 *       &eventdate=MM-DD-YYYY          (start date)
 *       &eventage=Birth+to+Five+Years||Kids
 *       &pagination=N                  (fixed 20 groups/page)
 *
 * The original `/api/search/index.php` now answers HTTP 200 with
 * `{"error": "no connection"}` (its Solr backend is gone); the SPA moved to
 * v2.php with the same query string. Requires a browser-ish User-Agent AND
 * a Referer header (without the Referer v2 also returns a 26-byte error).
 */

export interface BklynProviderDeps {
  /** API base by system key (NY0004 → https://discover.bklynlibrary.org). */
  feeds: Record<string, string>;
  fetchText: (url: string, headers?: Record<string, string>) => Promise<string>;
  findLibraryById: (id: string) => Library | undefined;
  /**
   * Every IMLS outlet of a system: locations are matched against ALL of
   * them (best match), so "Flatbush" and "East Flatbush" never trade events
   * depending on which outlets a page requested. Omitted → requested only.
   */
  outletsForSystem?: (systemKey: string) => Library[];
  cacheTtlMs?: number;
  now?: () => number;
  persistDir?: string;
  /** Wall clock for the walk deadline (injectable for tests). */
  clock?: () => number;
}

const PAGE_SIZE = 20;
// ~40 kid events/day system-wide (2026-12): 32 days ≈ 60 pages.
export const BKLYN_MAX_PAGES = 80;
// Solr ORs the ages. "Adults" used to be included for family events, but an
// event tagged Adults+Kids already matches "Kids", and an Adults-only event
// is dropped by the age mapper anyway — so it only doubled the paging.
const KID_AGES = "Birth to Five Years||Kids";
const BROWSER_HEADERS = {
  "user-agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)",
  referer: "https://discover.bklynlibrary.org/",
};
const MS_PER_DAY = 24 * 60 * 60 * 1000;
// One walk covers this many days from its start date whatever the caller's
// range, so a 14-day page and the 30-day /analysis share one cached walk.
const WALK_DAYS = 32;
// LAPL-style small parallel batches: ~60 pages ≈ 15 batches of ~0.6 s.
export const BKLYN_PAGE_CONCURRENCY = 4;
// Whole-walk deadline, checked before each batch. One batch in flight can
// add up to the 60 s fetch timeout, so 30 s keeps the worst case (~90 s)
// inside the observer's 90 s probe and Cloudflare's ~100 s origin limit.
export const BKLYN_WALK_DEADLINE_MS = 30_000;

function eventDateParam(start: Date): string {
  const month = String(start.getUTCMonth() + 1).padStart(2, "0");
  const day = String(start.getUTCDate()).padStart(2, "0");
  return `${month}-${day}-${start.getUTCFullYear()}`;
}

function pageUrl(base: string, eventdate: string, page: number): string {
  return (
    `${base}/api/search/v2.php?event=true&eventdate=${eventdate}` +
    `&eventage=${encodeURIComponent(KID_AGES)}&pagination=${page}`
  );
}

/** True when this page is the walk's last (short, or past the horizon). */
function isLastPage(pageDocs: BklynDoc[], horizonMs: number): boolean {
  if (pageDocs.length < PAGE_SIZE) return true; // pages hold 20 GROUPS
  const lastStart = Date.parse(String(pageDocs.at(-1)?.ds_event_start_date ?? ""));
  return Number.isFinite(lastStart) && lastStart >= horizonMs;
}

/**
 * Walks every page of one start date in parallel batches until a short
 * page or one ending past the horizon. Any failed page, the page cap or
 * the deadline fails the WHOLE walk, so the feed cache keeps serving the
 * last complete copy instead of a truncated list.
 */
async function walkPages(
  base: string,
  eventdate: string,
  horizonMs: number,
  deps: BklynProviderDeps,
): Promise<BklynDoc[]> {
  const clock = deps.clock ?? Date.now;
  const deadline = clock() + BKLYN_WALK_DEADLINE_MS;
  const docs: BklynDoc[] = [];
  for (let first = 1; first <= BKLYN_MAX_PAGES; first += BKLYN_PAGE_CONCURRENCY) {
    if (clock() > deadline) {
      throw new Error(`BPL walk ${eventdate} passed its ${BKLYN_WALK_DEADLINE_MS} ms deadline at page ${first}`);
    }
    const pages = Array.from(
      { length: Math.min(BKLYN_PAGE_CONCURRENCY, BKLYN_MAX_PAGES - first + 1) },
      (_, i) => first + i,
    );
    const batch = await Promise.all(
      pages.map((page) =>
        deps.fetchText(pageUrl(base, eventdate, page), BROWSER_HEADERS).then(parseBklynResponse),
      ),
    );
    for (const pageDocs of batch) {
      docs.push(...pageDocs);
      if (isLastPage(pageDocs, horizonMs)) return docs;
    }
  }
  throw new Error(`BPL walk ${eventdate} hit the ${BKLYN_MAX_PAGES}-page cap`);
}

/**
 * Best match over ALL outlets ("Flatbush Library" → Flatbush, not East
 * Flatbush), kept only when that outlet was requested. A location matching
 * no outlet is another site (dropped); no location → the lowest requested.
 */
function attribute(
  docs: BklynDoc[],
  libraries: Library[],
  systemOutlets: Library[] | undefined,
  range: DateRange,
): StorytimeEvent[] {
  const outlets = systemOutlets && systemOutlets.length > 0 ? systemOutlets : libraries;
  const requestedIds = new Set(libraries.map((library) => library.id));
  const centralOutlet = outlets.find((library) => library.id.endsWith("-002"));
  const lowestRequested = [...libraries].sort((a, b) => a.id.localeCompare(b.id))[0];
  return docs
    .filter((doc) => {
      const start = Date.parse(String(doc.ds_event_start_date ?? ""));
      return Number.isFinite(start) && start >= range.start.getTime() && start < range.end.getTime();
    })
    .map((doc) => {
      const locationName = String(doc.ss_event_location ?? "");
      const head = locationName.split(",")[0] ?? "";
      const branch =
        bestNameMatch([locationName, head], outlets) ??
        (centralOutlet && /\bcentral\b/i.test(locationName) ? centralOutlet : undefined);
      if (branch) return requestedIds.has(branch.id) ? mapBklynDoc(doc, branch.id) : null;
      if (locationName.length > 0) return null; // a site that is no outlet
      return mapBklynDoc(doc, lowestRequested.id);
    })
    .filter((event): event is StorytimeEvent => event !== null);
}

export function createBklynProvider(deps: BklynProviderDeps): EventProvider {
  // One cache entry per (base, start date, horizon): the assembled walk.
  const getWalk = createFeedCache({
    load: (cacheKey: string) => {
      const [base, eventdate, horizon] = cacheKey.split("|");
      return walkPages(base, eventdate, Number(horizon), deps);
    },
    ttlMs: deps.cacheTtlMs,
    now: deps.now,
    persistDir: deps.persistDir,
  });

  return {
    async getEvents(libraryIds: string[], range: DateRange) {
      const bySystem = new Map<string, Library[]>();
      for (const libraryId of libraryIds) {
        const library = deps.findLibraryById(libraryId);
        if (!library) continue;
        const systemKey = libraryId.split("-")[0];
        bySystem.set(systemKey, [...(bySystem.get(systemKey) ?? []), library]);
      }

      const results = await Promise.all(
        [...bySystem.entries()].map(async ([systemKey, libraries]) => {
          const base = deps.feeds[systemKey];
          if (!base) return [];
          const startDay = Date.UTC(
            range.start.getUTCFullYear(),
            range.start.getUTCMonth(),
            range.start.getUTCDate(),
          );
          const eventdate = eventDateParam(range.start);
          let docs: BklynDoc[];
          try {
            docs = await getWalk(`${base}|${eventdate}|${startDay + WALK_DAYS * MS_PER_DAY}`);
          } catch (error: unknown) {
            // Only reached with no good copy at all (SWR serves the last
            // complete walk otherwise): nothing honest to show.
            console.error(`BPL events walk for ${eventdate} failed`, error);
            return [];
          }
          return attribute(docs, libraries, deps.outletsForSystem?.(systemKey), range);
        }),
      );
      return results
        .flat()
        .sort((a, b) => new Date(a.startTime).getTime() - new Date(b.startTime).getTime());
    },
  };
}
