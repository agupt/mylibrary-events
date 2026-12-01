import type { AgeGroup, Library, StorytimeEvent } from "../../types";
import { namesOverlap, normalizeName } from "../nameMatch";
import {
  ageGroupsFromRange,
  classifyEventType,
  inferAgeGroupsFromText,
} from "../classify";
import type { DateRange, EventProvider } from "../eventProvider";
import { createFeedCache } from "../feedCache";
import { toWallClock } from "../time";

/**
 * New York Public Library (NY0778) adapter — NYPL's public GraphQL events API
 * (found by Amool via DevTools, 2026-11-30), the same call nypl.org/events
 * makes client-side:
 *   POST https://scout.nypl.org/api/graphql  operationName=CalendarEventList
 * No WAF on scout.nypl.org (the nypl.org HTML is Imperva-walled, which is why
 * this system used to be a cron-scraped browser snapshot).
 *
 * `userQueryString` mirrors the nypl.org/events URL query (read from the page
 * bundle; filter ids from the `CalendarFilters` query):
 *   event_starting_range=<unix s>  "on or after" — the ONLY date bound; there
 *                                  is no end param, results sort by start
 *   audience=kids                  coarse vendor audience "Children"
 *   page=N                         1-based, omitted for page 1
 * Page size is fixed at 24 (`limit`/`items_per_page`/adminFilters ignored).
 *
 * SYSTEM-WIDE by design (like LAPL): one day-quantized fetch per window,
 * cached and shared by every branch request. Pagination is BLIND — we never
 * trust pageCount; we page until a short page, or until a page reaches past
 * the window end (the API has no end bound), capped at MAX_PAGES.
 *
 * Ages: the per-event `audienceInterest` labels are authoritative —
 * "Infant (0-18 months)" / "Toddlers (18-36 months)" / "Pre-schoolers (3-5
 * years)" / "School Age (6-12 years)" go through ageGroupsFromRange;
 * "Families" adds all-ages; teen/adult-only labels drop the event; generic
 * "Children"/"Parents/Caregivers" fall back to title inference.
 *
 * Branch: location name, then the `/locations/<slug>` path, matched against
 * every NY0778 IMLS outlet. Online events (no branch) and the rare location
 * that matches no IMLS outlet are dropped — attributing them to an arbitrary
 * outlet would mislead nearby-branch results.
 */

const KEY_SEP = "||";
const MAX_DESCRIPTION_LENGTH = 280;
const TIME_ZONE = "America/New_York";
const EVENT_ORIGIN = "https://www.nypl.org";
const KID_AUDIENCE = "kids";

/** The API serves a fixed 24 items per page; a shorter page is the last. */
const PAGE_SIZE = 24;
/** ~58 pages cover the 14-day default; the cap bounds a 30-day window. */
export const MAX_PAGES = 130;
export const PAGE_CONCURRENCY = 4;
/**
 * scout.nypl.org intermittently answers a page with HTTP 502 under a
 * multi-page burst; one failed page would otherwise void the whole window.
 */
export const PAGE_ATTEMPTS = 3;
const DEFAULT_RETRY_DELAY_MS = 1_000;

const QUERY =
  "query CalendarEventList($adminFilters: AdminFilters, $userQueryString: String) { calendarEventList(adminFilters: $adminFilters, userQueryString: $userQueryString) { items { title slug date { timeStart timeEnd } summary audience audienceInterest { id name } series { id name } locations { id name room externalLocation path } registration { method status displayText } eventFormat } pageInfo { totalItems pageNumber pageCount } } }";

export interface NyplLocation {
  id: string;
  name: string;
  room: string;
  externalLocation: string;
  path: string;
}

export interface NyplRawItem {
  title: string;
  slug: string;
  /** Unix-seconds strings. */
  date: { timeStart: string; timeEnd: string };
  summary: string;
  audience: string;
  audienceInterest: Array<{ id: string; name: string }>;
  series: Array<{ id: string; name: string }>;
  locations: NyplLocation[];
  registration: { method: string; status: string; displayText: string } | null;
  eventFormat: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function asString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function asNamedList(value: unknown): Array<{ id: string; name: string }> {
  return Array.isArray(value)
    ? value.filter(isRecord).map((v) => ({ id: asString(v.id), name: asString(v.name) }))
    : [];
}

function toItem(raw: unknown): NyplRawItem | null {
  if (!isRecord(raw) || !isRecord(raw.date)) return null;
  const slug = asString(raw.slug);
  const timeStart = asString(raw.date.timeStart);
  if (!slug || !/^\d+$/.test(timeStart)) return null;
  const timeEnd = asString(raw.date.timeEnd);
  const registration = isRecord(raw.registration)
    ? {
        method: asString(raw.registration.method),
        status: asString(raw.registration.status),
        displayText: asString(raw.registration.displayText),
      }
    : null;
  return {
    title: asString(raw.title),
    slug,
    date: { timeStart, timeEnd: /^\d+$/.test(timeEnd) ? timeEnd : timeStart },
    summary: asString(raw.summary),
    audience: asString(raw.audience),
    audienceInterest: asNamedList(raw.audienceInterest),
    series: asNamedList(raw.series),
    locations: Array.isArray(raw.locations)
      ? raw.locations.filter(isRecord).map((l) => ({
          id: asString(l.id),
          name: asString(l.name),
          room: asString(l.room),
          externalLocation: asString(l.externalLocation),
          path: asString(l.path),
        }))
      : [],
    registration,
    eventFormat: asString(raw.eventFormat),
  };
}

/** Validates a CalendarEventList response; throws on GraphQL/shape errors. */
export function parseNyplResponse(text: string): NyplRawItem[] {
  const parsed: unknown = JSON.parse(text);
  if (isRecord(parsed) && Array.isArray(parsed.errors) && parsed.errors.length > 0) {
    const first = parsed.errors[0];
    throw new Error(`NYPL GraphQL error: ${isRecord(first) ? asString(first.message) : "unknown"}`);
  }
  const list =
    isRecord(parsed) && isRecord(parsed.data) ? parsed.data.calendarEventList : undefined;
  if (!isRecord(list) || !Array.isArray(list.items)) {
    throw new Error("NYPL response missing calendarEventList.items");
  }
  return list.items.map(toItem).filter((item): item is NyplRawItem => item !== null);
}

const RANGE_LABEL = /\d{1,2}\s*(?:-|–|to)\s*\d{1,2}/;
const ADULT_LABEL = /^(adults?|50\+|seniors?)$/i;
const FAMILY_LABEL = /famil/i;

/**
 * Age groups from NYPL's `audienceInterest` labels (vendor-authoritative).
 * Returns null when the event is teen/adult-only and must be dropped.
 */
export function nyplAgeGroups(item: NyplRawItem): AgeGroup[] | null {
  const labels = item.audienceInterest.map((a) => a.name.trim()).filter(Boolean);
  const ranged = new Set<AgeGroup>(
    labels.flatMap((label) => ageGroupsFromRange(label.toLowerCase()) ?? []),
  );
  const hasFamilies = labels.some((l) => FAMILY_LABEL.test(l));
  if (ranged.size > 0 || hasFamilies) {
    if (hasFamilies) ranged.add("all-ages");
    return [...ranged].sort();
  }

  // No kid range matched, so any remaining range label is teen/adult
  // ("Teens/Young Adults (13-18 years)", "Young Adults/Pre GED (16-24 years)").
  const nonKidLabelsOnly =
    labels.length > 0 && labels.every((l) => ADULT_LABEL.test(l) || RANGE_LABEL.test(l));
  if (nonKidLabelsOnly || item.audience !== "Children") return null;

  // Generic "Children" / "Parents/Caregivers": the title is the precise
  // signal (summaries say "children" for every age). The vendor audience is
  // Children, so text never drops the event — it narrows or stays all-ages.
  return inferAgeGroupsFromText(item.title) ?? ["all-ages"];
}

function locationSlug(path: string): string {
  const match = path.match(/^\/locations\/([^/?#]+)/);
  return match ? match[1].replace(/-/g, " ") : "";
}

/**
 * IMLS spells NYPL's numbered branches inconsistently ("58 Street Branch
 * Library" vs NYPL "58th Street Library", but "96th Street Branch"), so
 * ordinal suffixes are folded away before comparing.
 */
function branchKey(name: string): string {
  return normalizeName(name).replace(/\b(\d+)(?:st|nd|rd|th)\b/g, "$1");
}

/** Matches an event's locations to an IMLS outlet: exact before fuzzy. */
export function resolveNyplOutlet(
  locations: NyplLocation[],
  outlets: Library[],
): Library | undefined {
  const keyed = outlets.map((outlet) => ({ outlet, key: branchKey(outlet.name) }));
  const candidates = locations
    .flatMap((l) => [l.name, locationSlug(l.path)])
    .map(branchKey)
    .filter(Boolean);
  for (const candidate of candidates) {
    const exact = keyed.find((k) => k.key === candidate);
    if (exact) return exact.outlet;
  }
  for (const candidate of candidates) {
    const fuzzy = keyed.find((k) => namesOverlap(candidate, k.key));
    if (fuzzy) return fuzzy.outlet;
  }
  return undefined;
}

function isCancelled(item: NyplRawItem): boolean {
  return /cancel/i.test(item.registration?.status ?? "") || /^\s*cancel+ed\b/i.test(item.title);
}

function stripHtml(value: string): string {
  return value
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;|&apos;/g, "'")
    .replace(/\s+/g, " ")
    .trim();
}

/** Unix seconds of 00:00 on `isoDate` ("2026-11-30") in `timeZone`. */
export function zonedMidnightUnix(isoDate: string, timeZone: string): number {
  const [year, month, day] = isoDate.split("-").map(Number);
  const utcMidnight = Date.UTC(year, month - 1, day);
  const wallAtUtcMidnight = toWallClock(new Date(utcMidnight).toISOString(), timeZone);
  const offsetMs = utcMidnight - Date.parse(`${wallAtUtcMidnight}Z`);
  return (utcMidnight + offsetMs) / 1000;
}

function localIsoDate(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

/**
 * The first calendar day NOT covered by the range: the end's own date when
 * the end is a midnight (the events route's day-aligned windows), else the
 * next day (e.g. /analysis's `now + 30d`). Day-quantized for the cache key.
 */
function exclusiveEndDate(end: Date): string {
  const endDay = new Date(end.getFullYear(), end.getMonth(), end.getDate());
  if (endDay.getTime() === end.getTime()) return localIsoDate(endDay);
  return localIsoDate(new Date(end.getFullYear(), end.getMonth(), end.getDate() + 1));
}

export interface NyplProviderDeps {
  /** FSCSKEY → registry URL; the POST goes to its origin + path. */
  feeds: Record<string, string>;
  postJson: (url: string, body: unknown) => Promise<string>;
  findLibraryById: (id: string) => Library | undefined;
  outletsForSystem: (systemKey: string) => Library[];
  cacheTtlMs?: number;
  now?: () => number;
  persistDir?: string;
  /** Base backoff between page retries (linear); tests pass 0. */
  retryDelayMs?: number;
}

function requestBody(startUnix: number, page: number): unknown {
  const params = new URLSearchParams({
    event_starting_range: String(startUnix),
    audience: KID_AUDIENCE,
  });
  if (page > 1) params.set("page", String(page));
  return {
    operationName: "CalendarEventList",
    variables: { adminFilters: {}, userQueryString: params.toString() },
    query: QUERY,
  };
}

/** True when this page is the last one we need: short, or past the window. */
function isFinalPage(items: NyplRawItem[], stopUnix: number): boolean {
  if (items.length < PAGE_SIZE) return true;
  return Number(items[items.length - 1].date.timeStart) >= stopUnix;
}

/** One page, retried with linear backoff; the last error propagates. */
async function fetchPage(
  deps: NyplProviderDeps,
  endpoint: string,
  startUnix: number,
  page: number,
): Promise<NyplRawItem[]> {
  const delayMs = deps.retryDelayMs ?? DEFAULT_RETRY_DELAY_MS;
  let lastError: unknown;
  for (let attempt = 1; attempt <= PAGE_ATTEMPTS; attempt++) {
    try {
      return parseNyplResponse(await deps.postJson(endpoint, requestBody(startUnix, page)));
    } catch (error: unknown) {
      lastError = error;
      if (attempt < PAGE_ATTEMPTS) {
        await new Promise((resolve) => setTimeout(resolve, delayMs * attempt));
      }
    }
  }
  throw lastError;
}

/** Blind batched pagination for one window; deduped by slug + start. */
async function fetchWindow(
  deps: NyplProviderDeps,
  endpoint: string,
  startUnix: number,
  stopUnix: number,
): Promise<NyplRawItem[]> {
  const byOccurrence = new Map<string, NyplRawItem>();
  let nextPage = 1;
  let reachedEnd = false;
  while (!reachedEnd && nextPage <= MAX_PAGES) {
    const batch = Array.from(
      { length: Math.min(PAGE_CONCURRENCY, MAX_PAGES - nextPage + 1) },
      (_, i) => nextPage + i,
    );
    const pages = await Promise.all(
      batch.map((page) => fetchPage(deps, endpoint, startUnix, page)),
    );
    for (const items of pages) {
      for (const item of items) {
        const key = `${item.slug}${KEY_SEP}${item.date.timeStart}`;
        if (!byOccurrence.has(key)) byOccurrence.set(key, item);
      }
      if (isFinalPage(items, stopUnix)) reachedEnd = true;
    }
    nextPage += batch.length;
  }
  if (!reachedEnd) {
    console.warn(
      `NYPL: window ${startUnix}..${stopUnix} hit the ${MAX_PAGES}-page cap; later events may be dropped`,
    );
  }
  return [...byOccurrence.values()];
}

function toEvent(item: NyplRawItem, libraryId: string, ageGroups: AgeGroup[]): StorytimeEvent {
  const wall = (seconds: string) =>
    toWallClock(new Date(Number(seconds) * 1000).toISOString(), TIME_ZONE);
  const description = stripHtml(item.summary).slice(0, MAX_DESCRIPTION_LENGTH);
  return {
    id: `${EVENT_ORIGIN}${item.slug}#${item.date.timeStart}`,
    libraryId,
    title: item.title,
    eventType: classifyEventType(
      item.series.map((s) => s.name),
      `${item.title} ${description}`,
    ),
    ageGroups,
    startTime: wall(item.date.timeStart),
    endTime: wall(item.date.timeEnd),
    description,
    isAllDay: false,
  };
}

export function createNyplProvider(deps: NyplProviderDeps): EventProvider {
  const loadWindow = createFeedCache({
    load: async (cacheKey: string) => {
      const [endpoint, min, endExclusive] = cacheKey.split(KEY_SEP);
      const startUnix = zonedMidnightUnix(min, TIME_ZONE);
      const stopUnix = zonedMidnightUnix(endExclusive, TIME_ZONE);
      return fetchWindow(deps, endpoint, startUnix, stopUnix);
    },
    ttlMs: deps.cacheTtlMs,
    now: deps.now,
    persistDir: deps.persistDir,
  });

  return {
    async getEvents(libraryIds: string[], range: DateRange) {
      const requestedBySystem = new Map<string, Set<string>>();
      for (const libraryId of libraryIds) {
        if (!deps.findLibraryById(libraryId)) continue;
        const systemKey = libraryId.split("-")[0];
        requestedBySystem.set(
          systemKey,
          new Set([...(requestedBySystem.get(systemKey) ?? []), libraryId]),
        );
      }

      const min = localIsoDate(range.start);
      const endExclusive = exclusiveEndDate(range.end);
      const results = await Promise.all(
        [...requestedBySystem.entries()].map(async ([systemKey, requested]) => {
          const feed = deps.feeds[systemKey];
          if (!feed) return [];
          const url = new URL(feed);
          const endpoint = `${url.origin}${url.pathname}`;

          let items: NyplRawItem[];
          try {
            items = await loadWindow([endpoint, min, endExclusive].join(KEY_SEP));
          } catch (error: unknown) {
            console.error(`NYPL: failed to load ${endpoint}`, error);
            return [];
          }

          const outlets = deps.outletsForSystem(systemKey);
          return items.flatMap((item): StorytimeEvent[] => {
            if (item.eventFormat === "online" || isCancelled(item)) return [];
            const outlet = resolveNyplOutlet(item.locations, outlets);
            if (!outlet || !requested.has(outlet.id)) return [];
            const ageGroups = nyplAgeGroups(item);
            if (!ageGroups) return [];
            const event = toEvent(item, outlet.id, ageGroups);
            const start = Date.parse(event.startTime);
            return start >= range.start.getTime() && start < range.end.getTime()
              ? [event]
              : [];
          });
        }),
      );
      return results
        .flat()
        .sort((a, b) => new Date(a.startTime).getTime() - new Date(b.startTime).getTime());
    },
  };
}
