import type { AgeGroup, Library, StorytimeEvent } from "../../types";
import { namesOverlap, normalizeName } from "../nameMatch";
import {
  classifyEventType,
  inferAgeGroupsFromText,
  mapAudiencesToAgeGroups,
} from "../classify";
import type { DateRange, EventProvider } from "../eventProvider";
import { createFeedCache } from "../feedCache";
import { toWallClock } from "../time";

/**
 * WordPress "The Events Calendar" (Tribe) REST adapter, first used for San
 * Bernardino County Library (CA0109) after its `?ical=1` export started
 * returning a deliberate 403. The plugin's unauthenticated endpoint
 *   <site>/wp-json/tribe/events/v1/events?per_page=50&start_date=&end_date=
 * returns `{ events[], total, total_pages, next_rest_url }`. Each event has
 * `start_date` as floating wall-clock in its own `timezone` (plus
 * `utc_start_date`), a `venue` object (branch name + zip), audience-like
 * `categories` ("Library Beginners (0-5 years)", "Kids Zone (6-11 years)",
 * "Families (all ages)", "Seniors (65+)", "Adults (18+)") and topical `tags`.
 *
 * Pagination follows `next_rest_url` (same site only: a www./apex or scheme
 * variant is replayed on the registered origin) up to a page cap,
 * logging when the cap or a short count is hit — a pager is never trusted
 * silently. A failed page fails the whole load so the feed cache serves the
 * last-known-good copy instead of caching a truncated list.
 *
 * Registry URL is the endpoint base; the date window is generated per request.
 */

const KEY_SEP = "||";
const MAX_DESCRIPTION_LENGTH = 280;
const PER_PAGE = 50;
export const MAX_TRIBE_PAGES = 30;

/** Category labels that explicitly name a non-kid audience. */
// No trailing \b after "+": between "+" and ")" there is no word boundary.
const NON_KID_LABEL = /\b(?:adults?|teens?|young adults?|seniors?)\b|\b(?:18|21|55|65)\+/i;
const CANCELLED_TITLE = /^\s*(cancell?ed|postponed)\b/i;

export interface TribeRawEvent {
  id: string;
  title: string;
  startTime: string;
  endTime: string;
  description: string;
  categories: string[];
  tags: string[];
  venueName: string;
  venueZip: string;
  isAllDay: boolean;
}

interface TribeTerm {
  name?: string;
}

interface TribeVenue {
  venue?: string;
  zip?: string;
}

interface TribeApiEvent {
  id?: number | string;
  title?: string;
  description?: string;
  start_date?: string;
  end_date?: string;
  utc_start_date?: string;
  utc_end_date?: string;
  timezone?: string;
  all_day?: boolean;
  hide_from_listings?: boolean;
  categories?: TribeTerm[];
  tags?: TribeTerm[];
  venue?: TribeVenue | unknown[];
}

export interface TribePage {
  events: TribeRawEvent[];
  total: number | null;
  nextUrl: string | null;
}

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  nbsp: " ",
  quot: '"',
  apos: "'",
  lt: "<",
  gt: ">",
};

const MAX_CODE_POINT = 0x10ffff;

/** WordPress emits numeric entities freely (&#038; &#8220; &#x2019;). */
function decodeEntity(match: string, body: string): string {
  if (body.startsWith("#")) {
    const hex = body[1] === "x" || body[1] === "X";
    const code = Number.parseInt(body.slice(hex ? 2 : 1), hex ? 16 : 10);
    return Number.isFinite(code) && code > 0 && code <= MAX_CODE_POINT
      ? String.fromCodePoint(code)
      : match;
  }
  return NAMED_ENTITIES[body] ?? match;
}

function cleanText(value: unknown): string {
  return String(value ?? "")
    .replace(/<[^>]+>/g, " ")
    .replace(/&(#\d{1,7}|#[xX][0-9a-fA-F]{1,6}|amp|nbsp|quot|apos|lt|gt);/g, decodeEntity)
    .replace(/\s+/g, " ")
    .trim();
}

/** "2026-11-28 09:00:00" → floating ISO "2026-11-28T09:00:00". */
function toFloating(value: unknown): string | null {
  const m = String(value ?? "").match(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})/);
  return m ? `${m[1]}T${m[2]}` : null;
}

/**
 * Local wall-clock start/end. `start_date` is already wall-clock in the
 * event's own timezone; only when it is missing do we project the UTC field
 * through `timezone` (never treat UTC digits as local).
 */
function wallClock(local: unknown, utc: unknown, timeZone: string): string | null {
  const floating = toFloating(local);
  if (floating) return floating;
  const utcFloating = toFloating(utc);
  if (!utcFloating || !timeZone) return null;
  return toWallClock(`${utcFloating}Z`, timeZone);
}

function termNames(terms: TribeTerm[] | undefined): string[] {
  return Array.isArray(terms)
    ? terms.map((term) => cleanText(term?.name)).filter((name) => name.length > 0)
    : [];
}

function parseEvent(raw: TribeApiEvent): TribeRawEvent | null {
  if (raw.hide_from_listings === true) return null;
  const title = cleanText(raw.title);
  const timeZone = String(raw.timezone ?? "");
  const startTime = wallClock(raw.start_date, raw.utc_start_date, timeZone);
  if (!title || !startTime) return null;
  // An empty venue is serialized as [] rather than an object.
  const venue: TribeVenue =
    raw.venue && !Array.isArray(raw.venue) ? (raw.venue as TribeVenue) : {};
  return {
    id: `tribe-${raw.id ?? `${title}:${startTime}`}`,
    title,
    startTime,
    endTime: wallClock(raw.end_date, raw.utc_end_date, timeZone) ?? startTime,
    description: cleanText(raw.description).slice(0, MAX_DESCRIPTION_LENGTH),
    categories: termNames(raw.categories),
    tags: termNames(raw.tags),
    venueName: cleanText(venue.venue),
    venueZip: String(venue.zip ?? "").trim().slice(0, 5),
    isAllDay: raw.all_day === true,
  };
}

export function parseTribeResponse(jsonText: string): TribePage {
  const parsed: unknown = JSON.parse(jsonText);
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Tribe REST: response is not an object");
  }
  const body = parsed as {
    events?: unknown;
    total?: unknown;
    next_rest_url?: unknown;
  };
  if (!Array.isArray(body.events)) {
    throw new Error("Tribe REST: response has no events array");
  }
  const events = (body.events as TribeApiEvent[])
    .map(parseEvent)
    .filter((event): event is TribeRawEvent => event !== null);
  return {
    events,
    total: typeof body.total === "number" ? body.total : null,
    nextUrl:
      typeof body.next_rest_url === "string" && body.next_rest_url.length > 0
        ? body.next_rest_url
        : null,
  };
}

/**
 * Vendor audience categories are authoritative. Each label contributes the
 * groups it names (numeric ranges first, via mapAudiencesToAgeGroups); if no
 * label is a kid audience but one explicitly names adults/teens/seniors, the
 * event is dropped; only when the labels say nothing about age (none, or
 * purely topical ones) do we infer from title/description.
 */
export function tribeAgeGroups(raw: TribeRawEvent): AgeGroup[] | null {
  const groups = new Set<AgeGroup>();
  let hasNonKidLabel = false;
  for (const label of raw.categories) {
    const mapped = mapAudiencesToAgeGroups([label]);
    if (mapped) {
      for (const group of mapped) groups.add(group);
    } else if (NON_KID_LABEL.test(label)) {
      hasNonKidLabel = true;
    }
  }
  if (groups.size > 0) return [...groups].sort();
  if (hasNonKidLabel) return null;
  return inferAgeGroupsFromText(`${raw.title} ${raw.description}`);
}

function toStorytimeEvent(raw: TribeRawEvent, libraryId: string): StorytimeEvent | null {
  if (CANCELLED_TITLE.test(raw.title)) return null; // staff prefix, no structured flag
  const ageGroups = tribeAgeGroups(raw);
  if (ageGroups === null) return null;
  return {
    id: raw.id,
    libraryId,
    title: raw.title,
    eventType: classifyEventType(
      [...raw.tags, ...raw.categories],
      `${raw.title} ${raw.description}`,
    ),
    ageGroups,
    startTime: raw.startTime,
    endTime: raw.endTime,
    description: raw.description,
    isAllDay: raw.isAllDay,
  };
}

/**
 * Resolves a venue to one system outlet: zip first (a unique zip match
 * wins; several outlets sharing a zip are disambiguated by name), then name.
 */
export function resolveTribeOutlet(
  raw: Pick<TribeRawEvent, "venueName" | "venueZip">,
  outlets: Library[],
): Library | undefined {
  const byZip = raw.venueZip
    ? outlets.filter((outlet) => outlet.zipCode === raw.venueZip)
    : [];
  if (byZip.length === 1) return byZip[0];
  const candidates = byZip.length > 1 ? byZip : outlets;
  if (!raw.venueName) return byZip[0];
  const venue = normalizeName(raw.venueName);
  return (
    candidates.find((outlet) => normalizeName(outlet.name) === venue) ??
    candidates.find((outlet) => namesOverlap(raw.venueName, outlet.name)) ??
    byZip[0] ??
    outletNamedByCity(raw.venueName, outlets)
  );
}

/**
 * Some sites name a venue by its town alone ("Cookeville" for Putnam County
 * Library). That pins an outlet only when exactly one outlet sits in that
 * city; a city with several (Eaton: branch + admin + local-history room) is
 * ambiguous and stays unresolved.
 */
function outletNamedByCity(venueName: string, outlets: Library[]): Library | undefined {
  const city = venueName.trim().toLowerCase();
  const inCity = outlets.filter((outlet) => outlet.city.trim().toLowerCase() === city);
  return inCity.length === 1 ? inCity[0] : undefined;
}

/**
 * Venue-less events on some sites name their branch as a category instead
 * (Riverside Regional MO: "Perryville", "Scott City"; Carroll & Madison AR:
 * "Huntsville"). A category equal to an outlet's name, or to the city of
 * exactly one outlet, pins it. Categories pointing at two or more different
 * outlets (a system-wide program) pin nothing.
 */
export function outletFromCategories(
  categories: string[],
  outlets: Library[],
): Library | undefined {
  const matched = new Set<Library>();
  for (const category of categories) {
    const name = normalizeName(category);
    const outlet =
      outlets.find((candidate) => normalizeName(candidate.name) === name) ??
      outletNamedByCity(category, outlets);
    if (outlet) matched.add(outlet);
  }
  return matched.size === 1 ? [...matched][0] : undefined;
}

function isoDate(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

/**
 * A registry URL may carry its own `per_page` (some hosts abort the chunked
 * response past ~100 KB, so a 50-event page arrives as truncated JSON);
 * otherwise the default page size applies.
 */
function firstPageUrl(base: string, start: string, end: string): string {
  const url = new URL(base);
  if (!url.searchParams.has("per_page")) {
    url.searchParams.set("per_page", String(PER_PAGE));
  }
  url.searchParams.set("start_date", start);
  url.searchParams.set("end_date", `${end} 23:59:59`);
  return url.toString();
}

function siteHost(hostname: string): string {
  return hostname.toLowerCase().replace(/^www\./, "");
}

/**
 * WordPress builds `next_rest_url` from its own `home` setting, which often
 * differs from the registered host only by `www.` or scheme (pplc.us vs
 * www.pplc.us). Such a URL is the same site, so its path + query are replayed
 * on the registered origin; a genuinely different host is refused (null).
 */
export function sameSiteNextUrl(next: string, base: string): string | null {
  const nextUrl = new URL(next);
  const baseUrl = new URL(base);
  if (siteHost(nextUrl.hostname) !== siteHost(baseUrl.hostname)) return null;
  return new URL(`${nextUrl.pathname}${nextUrl.search}`, baseUrl.origin).toString();
}

export interface TribeRestProviderDeps {
  /** Endpoint base by system key, e.g. https://site/wp-json/tribe/events/v1/events */
  feeds: Record<string, string>;
  fetchText: (url: string, headers?: Record<string, string>) => Promise<string>;
  findLibraryById: (id: string) => Library | undefined;
  /** Every IMLS outlet of a system, so a venue resolves before filtering. */
  outletsForSystem?: (systemKey: string) => Library[];
  maxPages?: number;
  cacheTtlMs?: number;
  now?: () => number;
  persistDir?: string;
}

async function loadAllPages(
  deps: TribeRestProviderDeps,
  base: string,
  start: string,
  end: string,
): Promise<TribeRawEvent[]> {
  const maxPages = deps.maxPages ?? MAX_TRIBE_PAGES;
  const events: TribeRawEvent[] = [];
  let url: string | null = firstPageUrl(base, start, end);
  let total: number | null = null;
  let pages = 0;
  while (url !== null && pages < maxPages) {
    const page = parseTribeResponse(await deps.fetchText(url));
    pages += 1;
    total = total ?? page.total;
    events.push(...page.events);
    if (page.events.length === 0) break;
    url = page.nextUrl === null ? null : sameSiteNextUrl(page.nextUrl, base);
    if (page.nextUrl !== null && url === null) {
      console.error(`Tribe REST: ignoring cross-origin next_rest_url ${page.nextUrl} from ${base}`);
    }
  }
  if (url !== null) {
    console.error(
      `Tribe REST: page cap ${maxPages} hit for ${base} (${start}..${end}); ${events.length} of ${total ?? "?"} events loaded`,
    );
  } else if (total !== null && events.length < total) {
    // Hidden/unparseable items legitimately shrink the count; a big gap
    // means the pager lied — log it rather than trusting it silently.
    console.warn(`Tribe REST: ${base} reported ${total} events, parsed ${events.length}`);
  }
  return events;
}

export function createTribeRestProvider(deps: TribeRestProviderDeps): EventProvider {
  const loadEvents = createFeedCache({
    load: (cacheKey: string) => {
      const [base, start, end] = cacheKey.split(KEY_SEP);
      return loadAllPages(deps, base, start, end);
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

      const start = isoDate(range.start);
      const end = isoDate(range.end);

      const results = await Promise.all(
        [...bySystem.entries()].map(async ([systemKey, libraries]) => {
          const feed = deps.feeds[systemKey];
          if (!feed) return [];
          let raws: TribeRawEvent[];
          try {
            raws = await loadEvents([feed, start, end].join(KEY_SEP));
          } catch (error: unknown) {
            console.error(`Tribe REST: failed to load ${feed}`, error);
            return [];
          }

          const mainOutlet = [...libraries].sort((a, b) => a.id.localeCompare(b.id))[0];
          const requestedIds = new Set(libraries.map((library) => library.id));
          const knownOutlets = deps.outletsForSystem?.(systemKey) ?? [];
          const systemOutlets = knownOutlets.length > 0 ? knownOutlets : libraries;

          return raws
            .filter((raw) => {
              const t = Date.parse(raw.startTime);
              return t >= range.start.getTime() && t < range.end.getTime();
            })
            .map((raw) => {
              const hasVenue = Boolean(raw.venueName || raw.venueZip);
              // No venue → a branch-naming category may still pin the outlet;
              // otherwise main outlet (BiblioCommons convention). A venue or
              // category that resolves to an unrequested outlet, or a venue
              // that resolves to no outlet at all (off-site), is dropped.
              const outlet = hasVenue
                ? resolveTribeOutlet(raw, systemOutlets)
                : (outletFromCategories(raw.categories, systemOutlets) ?? mainOutlet);
              if (!outlet || !requestedIds.has(outlet.id)) return null;
              return toStorytimeEvent(raw, outlet.id);
            })
            .filter((event): event is StorytimeEvent => event !== null);
        }),
      );
      return results
        .flat()
        .sort((a, b) => new Date(a.startTime).getTime() - new Date(b.startTime).getTime());
    },
  };
}
