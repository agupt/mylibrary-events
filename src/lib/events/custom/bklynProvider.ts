import type { Library, StorytimeEvent } from "../../types";
import { namesOverlap } from "../nameMatch";
import { classifyEventType, mapAudiencesToAgeGroups } from "../classify";
import type { DateRange, EventProvider } from "../eventProvider";
import { createFeedCache } from "../feedCache";
import { toWallClock } from "../time";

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
 * v2 docs carry ds_event_start_date (UTC), ss_event_location (branch),
 * ts_event_age, tm_event_tags (array), ss_item_id, is_event_canceled; the
 * v1 names (ss_event_age, sm_event_tags, item_id) are still accepted.
 */

export interface BklynDoc {
  ts_title?: string;
  ts_body?: string;
  ds_event_start_date?: string;
  ds_event_end_date?: string;
  ss_event_location?: string;
  ts_event_age?: string;
  ss_event_age?: string;
  tm_event_tags?: string[];
  sm_event_tags?: string | string[];
  is_event_canceled?: string | number;
  ss_item_id?: string;
  item_id?: string;
  id?: string;
}

const PAGE_SIZE = 20;
// ~40 kid events/day system-wide (2026-12): 30 days ≈ 55 pages. Paging
// stops at the first short page or once past the range end; logged if hit.
const MAX_PAGES = 80;
const MAX_DESCRIPTION_LENGTH = 280;
// Solr ORs the ages. "Adults" used to be included for family events, but an
// event tagged Adults+Kids already matches "Kids", and an Adults-only event
// is dropped by the age mapper anyway — so it only doubled the paging.
const KID_AGES = "Birth to Five Years||Kids";

function stripHtml(html: string): string {
  return html
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, " ")
    .trim();
}

interface BklynSearchResponse {
  error?: unknown;
  grouped?: { ss_grouping?: { groups?: Array<{ doclist?: { docs?: BklynDoc[] } }> } };
}

/**
 * Parses one search page. Throws on an error-shaped or unrecognised body
 * (e.g. HTTP 200 `{"error": "no connection"}`) so the feed cache keeps the
 * last good copy and /analysis reports the feed unreachable — a broken API
 * must never read as "0 events". An empty `groups` array is a real empty page.
 */
export function parseBklynResponse(json: string): BklynDoc[] {
  const parsed = JSON.parse(json) as BklynSearchResponse | null;
  const groups = parsed?.grouped?.ss_grouping?.groups;
  if (!Array.isArray(groups)) {
    const reason =
      parsed && typeof parsed === "object" && "error" in parsed
        ? `API error: ${String(parsed.error)}`
        : "unrecognised response shape";
    throw new Error(`BPL search ${reason}`);
  }
  return groups.flatMap((group) => group.doclist?.docs ?? []);
}

function tagsOf(doc: BklynDoc): string[] {
  if (Array.isArray(doc.tm_event_tags)) return doc.tm_event_tags.map(String);
  if (Array.isArray(doc.sm_event_tags)) return doc.sm_event_tags.map(String);
  return String(doc.sm_event_tags ?? "")
    .replace(/^\[|\]$/g, "")
    .split(",")
    .map((tag) => tag.replace(/^['" ]+|['" ]+$/g, ""))
    .filter(Boolean);
}

export function mapBklynDoc(doc: BklynDoc, libraryId: string): StorytimeEvent | null {
  const title = stripHtml(String(doc.ts_title ?? ""));
  const startTime = String(doc.ds_event_start_date ?? "");
  if (!title || Number.isNaN(Date.parse(startTime))) return null;
  if (String(doc.is_event_canceled) === "1") return null;

  const ageGroups = mapAudiencesToAgeGroups(
    String(doc.ts_event_age ?? doc.ss_event_age ?? "")
      .split(",")
      .map((age) => age.trim())
      .filter(Boolean),
  );
  if (ageGroups === null) return null; // teen/adult-only

  return {
    id: String(doc.ss_item_id ?? doc.item_id ?? doc.id ?? `${title}:${startTime}`),
    libraryId,
    title,
    eventType: classifyEventType(tagsOf(doc), title),
    ageGroups,
    // Solr stores UTC instants; emit Eastern wall-clock like every
    // other adapter (BPL is New York only)
    startTime: toWallClock(startTime, "America/New_York"),
    endTime: toWallClock(
      Number.isNaN(Date.parse(String(doc.ds_event_end_date))) ? startTime : String(doc.ds_event_end_date),
      "America/New_York",
    ),
    description: stripHtml(String(doc.ts_body ?? "")).slice(0, MAX_DESCRIPTION_LENGTH),
  };
}

export interface BklynProviderDeps {
  /** API base by system key (NY0004 → https://discover.bklynlibrary.org). */
  feeds: Record<string, string>;
  fetchText: (url: string, headers?: Record<string, string>) => Promise<string>;
  findLibraryById: (id: string) => Library | undefined;
  cacheTtlMs?: number;
  now?: () => number;
  persistDir?: string;
}

export function createBklynProvider(deps: BklynProviderDeps): EventProvider {
  const getPage = createFeedCache({
    load: (url) =>
      deps
        .fetchText(url, {
          "user-agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)",
          referer: "https://discover.bklynlibrary.org/",
        })
        .then(parseBklynResponse),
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
          const start = range.start;
          const eventdate = `${String(start.getUTCMonth() + 1).padStart(2, "0")}-${String(
            start.getUTCDate(),
          ).padStart(2, "0")}-${start.getUTCFullYear()}`;

          const docs: BklynDoc[] = [];
          for (let page = 1; page <= MAX_PAGES; page += 1) {
            let pageDocs: BklynDoc[];
            try {
              pageDocs = await getPage(
                `${base}/api/search/v2.php?event=true&eventdate=${eventdate}` +
                  `&eventage=${encodeURIComponent(KID_AGES)}&pagination=${page}`,
              );
            } catch (error: unknown) {
              console.error(`BPL events page ${page} failed`, error);
              break;
            }
            docs.push(...pageDocs);
            // Pages hold 20 GROUPS; a short page is the last one.
            if (pageDocs.length < PAGE_SIZE) break;
            const lastStart = Date.parse(
              String(pageDocs[pageDocs.length - 1]?.ds_event_start_date ?? ""),
            );
            if (Number.isFinite(lastStart) && lastStart >= range.end.getTime()) {
              break;
            }
            if (page === MAX_PAGES) {
              console.warn(
                `BPL: hit ${MAX_PAGES}-page cap for range starting ${eventdate}; results truncated`,
              );
            }
          }

          const centralOutlet = libraries.find((l) => l.id.endsWith("-002"));
          return docs
            .filter((doc) => {
              const start = Date.parse(String(doc.ds_event_start_date ?? ""));
              return (
                Number.isFinite(start) &&
                start >= range.start.getTime() &&
                start < range.end.getTime()
              );
            })
            .map((doc) => {
              const locationName = String(doc.ss_event_location ?? "");
              const branch =
                libraries.find((library) => namesOverlap(locationName, library.name)) ??
                (centralOutlet && /\bcentral\b/i.test(locationName) ? centralOutlet : undefined);
              if (locationName.length > 0 && !branch) {
                return null; // a branch the user didn't select
              }
              const target = branch ?? libraries[0];
              return mapBklynDoc(doc, target.id);
            })
            .filter((event): event is StorytimeEvent => event !== null);
        }),
      );
      return results
        .flat()
        .sort(
          (a, b) => new Date(a.startTime).getTime() - new Date(b.startTime).getTime(),
        );
    },
  };
}
