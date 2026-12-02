import type { Library, StorytimeEvent } from "../../types";
import { bestNameMatch, normalizeName } from "../nameMatch";
import { classifyEventType, mapAudiencesToAgeGroups } from "../classify";
import type { DateRange, EventProvider } from "../eventProvider";
import { createFeedCache } from "../feedCache";
import { parseLibcalRss, type LibcalRssEvent } from "./parseLibcalRss";

export interface LibcalRssProviderDeps {
  /** rss.php?m=month&cid=N feed URL by system key. */
  feeds: Record<string, string>;
  fetchText: (url: string) => Promise<string>;
  findLibraryById: (id: string) => Library | undefined;
  /**
   * Total IMLS outlets in a system. Single-outlet systems have no branch
   * ambiguity, so a departmental libcal:campus ("Youth Services") that
   * matches no outlet name must NOT drop the event — it can only belong to
   * the one outlet. Omitted → treated as multi-outlet (drop on mismatch).
   */
  outletCountForSystem?: (systemKey: string) => number;
  /**
   * Every IMLS outlet of a system. Campus labels are matched against ALL
   * outlets (best match), so an event lands on the same outlet whichever
   * outlets a page requested. Omitted → only the requested outlets.
   */
  outletsForSystem?: (systemKey: string) => Library[];
  /**
   * Registry `campusAliases` by system key: libcal:campus label → outlet
   * id, consulted before name matching (labels compared normalized).
   */
  campusAliases?: Record<string, Record<string, string>>;
  cacheTtlMs?: number;
  now?: () => number;
  persistDir?: string;
  /** Pause between calendar batches (injectable for tests). */
  sleep?: (ms: number) => Promise<void>;
}

function systemKeyOf(libraryId: string): string {
  return libraryId.split("-")[0];
}

/**
 * Branch-name candidates for one event. LibCal puts the branch in
 * libcal:campus ("Wenatchee") and often prefixes the room in
 * libcal:location ("Wenatchee- Lupine Meeting Room"); the two were once
 * matched only as one concatenated string, which a whole-name containment
 * test can never match ("wenatchee wenatchee lupine meeting room").
 */
function branchCandidates(event: LibcalRssEvent): string[] {
  const locationHead = event.location.split(/\s*[-–—:]\s/)[0] ?? "";
  return [event.campus, locationHead, `${event.campus} ${event.location}`];
}

/** Outlet a registry campus alias assigns this event's campus to, if any. */
function aliasedOutlet(
  campus: string,
  aliases: Record<string, string> | undefined,
  outlets: readonly Library[],
): Library | undefined {
  if (!aliases || campus.length === 0) return undefined;
  const label = normalizeName(campus);
  const entry = Object.entries(aliases).find(([alias]) => normalizeName(alias) === label);
  return entry ? outlets.find((library) => library.id === entry[1]) : undefined;
}

/**
 * LibCal's rss.php returns at most 300 items per request, silently: NCW
 * Libraries' 30 branch calendars in one `cid=a,b,…` request came back as
 * exactly 300 of 332 events (2026-12-01).
 */
export const LIBCAL_RSS_ITEM_CAP = 300;
// Gentle on one vendor host: 3 calendars at a time with a pause between
// batches (NCW's 30 branch calendars: 10 batches, ~2-3 s), and a hard cap
// on calendars per feed so a bad registry URL can't fan out unbounded.
const CALENDAR_FETCH_CONCURRENCY = 3;
const CALENDAR_BATCH_PAUSE_MS = 250;
export const MAX_CALENDARS_PER_FEED = 40;
const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function listParam(url: URL, name: string): string[] {
  return [
    ...new Set(
      (url.searchParams.get(name) ?? "")
        .split(",")
        .map((value) => value.trim())
        .filter(Boolean),
    ),
  ];
}

/**
 * A registry URL may list several calendars (`cid=1,2,3` — one per branch
 * is common) or, for a system with one all-branch calendar, several
 * campuses (`cid=N&cam=1,2,3` — rss.php's branch filter, the `cm[]` ids of
 * the calendar page's Branch dropdown). Each calendar/campus is requested
 * on its own so no single response hits the item cap; a campus split keeps
 * the cid list intact in every request. A single-valued URL is unchanged.
 */
export function calendarUrls(feedUrl: string): string[] {
  const url = new URL(feedUrl);
  const campuses = listParam(url, "cam");
  const [param, values] = campuses.length > 1 ? ["cam", campuses] : ["cid", listParam(url, "cid")];
  if (values.length <= 1) return [feedUrl];
  return values.map((value) => {
    const single = new URL(feedUrl);
    single.searchParams.set(param, value);
    return single.toString();
  });
}

/**
 * Loads every calendar of a feed URL and merges them (deduped by event id).
 * One failed calendar fails the whole load: a partial listing would read as
 * a quiet branch, so the cache keeps the last complete copy instead.
 */
async function loadCalendars(
  feedUrl: string,
  fetchText: (url: string) => Promise<string>,
  sleep: (ms: number) => Promise<void>,
): Promise<LibcalRssEvent[]> {
  const all = calendarUrls(feedUrl);
  if (all.length > MAX_CALENDARS_PER_FEED) {
    console.warn(
      `LibCal feed ${feedUrl} lists ${all.length} calendars; loading the first ${MAX_CALENDARS_PER_FEED}`,
    );
  }
  const urls = all.slice(0, MAX_CALENDARS_PER_FEED);
  const loaded: LibcalRssEvent[][] = [];
  for (let i = 0; i < urls.length; i += CALENDAR_FETCH_CONCURRENCY) {
    if (i > 0) await sleep(CALENDAR_BATCH_PAUSE_MS);
    const batch = urls.slice(i, i + CALENDAR_FETCH_CONCURRENCY);
    loaded.push(...(await Promise.all(batch.map((url) => fetchText(url).then(parseLibcalRss)))));
  }
  loaded.forEach((events, index) => {
    if (events.length >= LIBCAL_RSS_ITEM_CAP) {
      console.warn(
        `LibCal RSS ${urls[index]} returned ${events.length} items (the per-request cap); events are likely missing`,
      );
    }
  });
  return [...new Map(loaded.flat().map((event) => [event.id, event])).values()];
}

function toStorytimeEvent(
  event: LibcalRssEvent,
  libraryId: string,
): StorytimeEvent | null {
  // libcal:audience is structured ("Children Ages 0-5"); numeric ranges
  // map precisely, keyword labels fall back to the shared mapper.
  const ageGroups =
    event.audiences.length > 0
      ? mapAudiencesToAgeGroups(event.audiences)
      : ["all-ages" as const];
  if (ageGroups === null) {
    return null; // teen/adult-only program
  }
  return {
    id: event.id,
    libraryId,
    title: event.title,
    eventType: classifyEventType(event.categories, event.title),
    ageGroups,
    // Floating local wall-clock time — LibCal reports the library's own
    // timezone, which is what patrons care about.
    startTime: event.startTime,
    endTime: event.endTime,
    description: event.description,
    isAllDay: event.isAllDay,
  };
}

/**
 * EventProvider over LibCal events RSS (rss.php?m=month&cid=N). One feed
 * covers a system's calendar; events are attributed to branches via
 * libcal:campus/location, with unattributed events assigned once to the
 * lowest-sequence requested outlet. Note: month mode only serves the
 * current month's remaining events — a 14-day window near month-end will
 * be partially covered until LibCal rolls over.
 */
export function createLibcalRssProvider(deps: LibcalRssProviderDeps): EventProvider {
  const getFeedEvents = createFeedCache({
    load: (url) => loadCalendars(url, deps.fetchText, deps.sleep ?? defaultSleep),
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
        const systemKey = systemKeyOf(libraryId);
        bySystem.set(systemKey, [...(bySystem.get(systemKey) ?? []), library]);
      }

      const results = await Promise.all(
        [...bySystem.entries()].map(async ([systemKey, libraries]) => {
          const feedUrl = deps.feeds[systemKey];
          if (!feedUrl) {
            return [];
          }
          let feedEvents: LibcalRssEvent[];
          try {
            feedEvents = await getFeedEvents(feedUrl);
          } catch (error: unknown) {
            console.error(`Failed to load LibCal RSS feed ${feedUrl}`, error);
            return [];
          }
          const mainOutlet = [...libraries].sort((a, b) =>
            a.id.localeCompare(b.id),
          )[0];
          // Single-outlet systems put departments/rooms in libcal:campus
          // ("Youth Services"), never a branch name — so a campus mismatch
          // must not drop the event; it can only belong to the one outlet.
          const isSingleOutlet = deps.outletCountForSystem?.(systemKey) === 1;
          // IMLS convention: FSCS sequence 002 is the system's central
          // outlet. LibCal often names it just "Central Library" or
          // "Main Library", which shares no words with the IMLS name
          // (e.g. "Denver Public Library").
          const systemOutlets = deps.outletsForSystem?.(systemKey) ?? libraries;
          const outlets = systemOutlets.length > 0 ? systemOutlets : libraries;
          const centralOutlet = outlets.find((library) => library.id.endsWith("-002"));
          const requestedIds = new Set(libraries.map((library) => library.id));
          const aliases = deps.campusAliases?.[systemKey];
          return feedEvents
            // LibCal has no cancelled flag in RSS — staff prefix titles
            // with "CANCELLED"; internal programs with "STAFF ONLY".
            .filter((event) => !/^\s*(cancell?ed|staff only)\b/i.test(event.title))
            .filter((event) => {
              const start = Date.parse(event.startTime);
              return start >= range.start.getTime() && start < range.end.getTime();
            })
            .map((event) => {
              const branch =
                aliasedOutlet(event.campus, aliases, outlets) ??
                bestNameMatch(branchCandidates(event), outlets) ??
                (centralOutlet && /\b(central|main)\b/i.test(event.campus)
                  ? centralOutlet
                  : undefined);
              if (branch) {
                // Attributed to a known outlet: keep only if it was requested
                return requestedIds.has(branch.id)
                  ? toStorytimeEvent(event, branch.id)
                  : null;
              }
              const hasCampusData = event.campus.length > 0;
              if (hasCampusData && !isSingleOutlet) {
                return null; // a campus that is no requested outlet (e.g. "Bookmobile")
              }
              return toStorytimeEvent(event, mainOutlet.id);
            })
            .filter((event): event is StorytimeEvent => event !== null);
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
