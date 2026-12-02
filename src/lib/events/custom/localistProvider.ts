import type { Library, StorytimeEvent } from "../../types";
import { resolveVenueOutlet } from "../nameMatch";
import { ageGroupsFromAudienceLabels, classifyEventType } from "../classify";
import type { DateRange, EventProvider } from "../eventProvider";
import { createFeedCache } from "../feedCache";

/**
 * Localist adapter, first used for Enoch Pratt Free Library (MD0003,
 * calendar.prattlibrary.org). Localist instances expose an unauthenticated
 * JSON API:
 *   <host>/api/2/events?start=YYYY-MM-DD&end=YYYY-MM-DD&pp=100&page=N
 * returning `{ events: [{ event }], page: { current, total } }` — one entry
 * per *instance* in the window (a weekly storytime appears once per week,
 * each with a single `event_instances[0]`).
 *
 * Signals: `filters.event_target_audience` (Pratt: "Kids", "Ages birth-2",
 * "Ages 3-5", "Teens", "Adults", "Seniors") is the authoritative age source;
 * any filter key containing "audience" is read so other instances'
 * vocabularies work too. `filters.event_types` + `tags` drive the event
 * type. `location_name` + `geo.street`/`geo.zip` resolve the branch. Instance `start`
 * carries the library's own offset ("2026-12-02T10:30:00-05:00"), so its
 * wall-clock digits are already local — no tz projection.
 *
 * Pagination is blind: page until a short page, capped at MAX_LOCALIST_PAGES
 * (logged) — the pager is never trusted alone. A failed page fails the whole
 * load so the feed cache keeps serving the last-known-good copy.
 *
 * Registry URL is the API base (https://<host>/api/2/events).
 */

const KEY_SEP = "||";
const MAX_DESCRIPTION_LENGTH = 280;
export const LOCALIST_PAGE_SIZE = 100;
export const MAX_LOCALIST_PAGES = 20;
const CANCELLED_TITLE = /^\s*(cancell?ed|postponed)\b/i;

export interface LocalistRawEvent {
  id: string;
  title: string;
  startTime: string;
  endTime: string;
  description: string;
  audiences: string[];
  types: string[];
  locationName: string;
  zip: string;
  street: string;
  isAllDay: boolean;
}

interface LocalistTerm {
  name?: string;
}

interface LocalistInstance {
  event_instance?: { id?: number | string; start?: string; end?: string | null; all_day?: boolean };
}

interface LocalistApiEvent {
  id?: number | string;
  title?: string;
  status?: string;
  description_text?: string;
  location_name?: string;
  tags?: unknown;
  geo?: { zip?: string; street?: string } | null;
  filters?: Record<string, LocalistTerm[] | undefined>;
  event_instances?: LocalistInstance[];
}

export interface LocalistPage {
  events: LocalistRawEvent[];
  /** Raw entries on the page (before parse filtering) — drives pagination. */
  rawCount: number;
  totalPages: number | null;
}

/** "2026-12-02T10:30:00-05:00" → floating "2026-12-02T10:30:00". */
function toFloating(value: unknown): string | null {
  const m = String(value ?? "").match(/^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})(:\d{2})?/);
  return m ? `${m[1]}T${m[2]}${m[3] ?? ":00"}` : null;
}

function clean(value: unknown): string {
  return String(value ?? "").replace(/\s+/g, " ").trim();
}

function termNames(terms: LocalistTerm[] | undefined): string[] {
  return Array.isArray(terms) ? terms.map((term) => clean(term?.name)).filter(Boolean) : [];
}

function parseEvent(raw: LocalistApiEvent): LocalistRawEvent | null {
  if (raw.status && raw.status !== "live") return null;
  const instance = raw.event_instances?.[0]?.event_instance;
  const title = clean(raw.title);
  const startTime = toFloating(instance?.start);
  if (!title || !startTime) return null;
  const filters = raw.filters ?? {};
  const audiences = Object.entries(filters)
    .filter(([key]) => /audience/i.test(key))
    .flatMap(([, terms]) => termNames(terms));
  const tags = Array.isArray(raw.tags) ? raw.tags.map(clean).filter(Boolean) : [];
  return {
    id: `localist-${instance?.id ?? `${raw.id}:${startTime}`}`,
    title,
    startTime,
    endTime: toFloating(instance?.end) ?? startTime,
    description: clean(raw.description_text).slice(0, MAX_DESCRIPTION_LENGTH),
    audiences,
    types: [...termNames(filters.event_types), ...tags],
    locationName: clean(raw.location_name),
    zip: clean(raw.geo?.zip),
    street: clean(raw.geo?.street),
    isAllDay: instance?.all_day === true,
  };
}

export function parseLocalistResponse(jsonText: string): LocalistPage {
  const parsed: unknown = JSON.parse(jsonText);
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Localist: response is not an object");
  }
  const body = parsed as { events?: unknown; page?: { total?: unknown } };
  if (!Array.isArray(body.events)) {
    throw new Error("Localist: response has no events array");
  }
  const entries = body.events as Array<{ event?: LocalistApiEvent }>;
  const events = entries
    .map((entry) => (entry?.event ? parseEvent(entry.event) : null))
    .filter((event): event is LocalistRawEvent => event !== null);
  const total = body.page?.total;
  return {
    events,
    rawCount: entries.length,
    totalPages: typeof total === "number" ? total : null,
  };
}

function toStorytimeEvent(raw: LocalistRawEvent, libraryId: string): StorytimeEvent | null {
  if (CANCELLED_TITLE.test(raw.title)) return null;
  const ageGroups = ageGroupsFromAudienceLabels(raw.audiences, `${raw.title} ${raw.description}`);
  if (ageGroups === null) return null; // adult/teen-only
  return {
    id: raw.id,
    libraryId,
    title: raw.title,
    eventType: classifyEventType(raw.types, `${raw.title} ${raw.description}`),
    ageGroups,
    startTime: raw.startTime,
    endTime: raw.endTime,
    description: raw.description,
    isAllDay: raw.isAllDay,
  };
}

export interface LocalistProviderDeps {
  feeds: Record<string, string>;
  fetchText: (url: string, headers?: Record<string, string>) => Promise<string>;
  findLibraryById: (id: string) => Library | undefined;
  outletsForSystem?: (systemKey: string) => Library[];
  maxPages?: number;
  cacheTtlMs?: number;
  now?: () => number;
  persistDir?: string;
}

async function loadAllPages(
  deps: LocalistProviderDeps,
  base: string,
  start: string,
  end: string,
): Promise<LocalistRawEvent[]> {
  const maxPages = deps.maxPages ?? MAX_LOCALIST_PAGES;
  const events: LocalistRawEvent[] = [];
  for (let page = 1; page <= maxPages; page += 1) {
    const url = new URL(base);
    url.searchParams.set("start", start);
    url.searchParams.set("end", end);
    url.searchParams.set("pp", String(LOCALIST_PAGE_SIZE));
    url.searchParams.set("page", String(page));
    const result = parseLocalistResponse(await deps.fetchText(url.toString()));
    events.push(...result.events);
    if (result.rawCount < LOCALIST_PAGE_SIZE) return events;
  }
  console.error(
    `Localist: page cap ${maxPages} hit for ${base} (${start}..${end}); ${events.length} events loaded`,
  );
  return events;
}

function isoDate(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

export function createLocalistProvider(deps: LocalistProviderDeps): EventProvider {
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
          let raws: LocalistRawEvent[];
          try {
            raws = await loadEvents([feed, start, end].join(KEY_SEP));
          } catch (error: unknown) {
            console.error(`Localist: failed to load ${feed}`, error);
            return [];
          }
          const known = deps.outletsForSystem?.(systemKey) ?? [];
          const outlets = known.length > 0 ? known : libraries;
          const mainOutlet = [...outlets].sort((a, b) => a.id.localeCompare(b.id))[0];
          const requestedIds = new Set(libraries.map((library) => library.id));

          return raws
            .filter((raw) => {
              const t = Date.parse(raw.startTime);
              return t >= range.start.getTime() && t < range.end.getTime();
            })
            .map((raw) => {
              const outlet = resolveVenueOutlet(
                raw.locationName,
                raw.zip,
                outlets,
                mainOutlet,
                raw.street,
              );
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
