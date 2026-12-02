import { XMLParser } from "fast-xml-parser";
import type { Library, StorytimeEvent } from "../../types";
import { resolveVenueOutlet } from "../nameMatch";
import { ageGroupsFromAudienceLabels, classifyEventType } from "../classify";
import type { DateRange, EventProvider } from "../eventProvider";
import { createFeedCache } from "../feedCache";

/**
 * Assabet Interactive adapter (`<slug>.assabetinteractive.com`, ~20 mostly
 * New England systems). Each calendar page advertises, via
 * `<link rel="alternate">`, an unauthenticated structured XML export:
 *   https://<slug>.assabetinteractive.com/calendar/upcoming-events.exml
 * `<event><item>…</item>…</event>` covering roughly the next month (no
 * paging, no window params). Per item: `date1` ("2026/12/02"), `time`/
 * `endtime` ("9:00 AM" — explicit AM/PM, local wall clock), `library`
 * ("East Branch, 115 Broadway, Somerville, MA, 02145" — branch name + zip for
 * attribution), `eventtypes` ("Children,Storytimes" / "Adult,ELL" — audience
 * and topic labels mixed) and `agegroups` (often empty). The RSS sibling
 * carries less structure, so EXML is the source.
 *
 * Registry URL is the full .exml URL.
 */

const MAX_DESCRIPTION_LENGTH = 280;
const CANCELLED_TITLE = /^\s*(cancell?ed|postponed|staff only)\b/i;

export interface AssabetRawEvent {
  id: string;
  title: string;
  startTime: string;
  endTime: string;
  description: string;
  labels: string[];
  venueName: string;
  venueZip: string;
  venueStreet: string;
  isAllDay: boolean;
}

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  nbsp: " ",
  quot: '"',
  apos: "'",
  lt: "<",
  gt: ">",
};

function decodeEntity(match: string, body: string): string {
  if (body.startsWith("#")) {
    const hex = body[1] === "x" || body[1] === "X";
    const code = Number.parseInt(body.slice(hex ? 2 : 1), hex ? 16 : 10);
    return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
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

/** CDATA-aware text of a parsed node. */
function text(node: unknown): string {
  if (node && typeof node === "object" && "__cdata" in node) {
    return String((node as { __cdata: unknown }).__cdata ?? "");
  }
  return typeof node === "string" || typeof node === "number" ? String(node) : "";
}

/** "2026/12/02" + "9:05 PM" → "2026-12-02T21:05:00"; no time → date midnight. */
export function assabetDateTime(date: string, time: string): string | null {
  const d = date.trim().match(/^(\d{4})\/(\d{2})\/(\d{2})$/);
  if (!d) return null;
  const t = time.trim().match(/^(\d{1,2}):(\d{2})\s*([AP])\.?M\.?$/i);
  if (!t) return `${d[1]}-${d[2]}-${d[3]}T00:00:00`;
  const hour = (Number(t[1]) % 12) + (t[3].toUpperCase() === "P" ? 12 : 0);
  return `${d[1]}-${d[2]}-${d[3]}T${String(hour).padStart(2, "0")}:${t[2]}:00`;
}

/** "East Branch, 115 Broadway, Somerville, MA, 02145" → name + street + zip. */
function splitLibraryField(value: string): { name: string; street: string; zip: string } {
  const parts = value.split(",").map((part) => part.trim());
  const last = parts[parts.length - 1] ?? "";
  const zip = /^\d{5}/.test(last) ? last.slice(0, 5) : "";
  // Street only when the field is complete ("name, street, city, ST, zip").
  const street = zip && parts.length >= 5 ? parts[1] : "";
  return { name: parts[0] ?? "", street, zip };
}

function splitLabels(value: string): string[] {
  return value
    .split(",")
    .map((label) => label.trim())
    .filter(Boolean);
}

function parseItem(item: Record<string, unknown>): AssabetRawEvent | null {
  const title = cleanText(text(item.title));
  const date = text(item.date1);
  const time = text(item.time);
  const startTime = assabetDateTime(date, time);
  if (!title || !startTime) return null;
  const endTime = assabetDateTime(text(item.enddate1) || date, text(item.endtime)) ?? startTime;
  const library = splitLibraryField(cleanText(text(item.library)));
  return {
    id: `assabet-${cleanText(text(item.id)) || title}-${startTime}`,
    title,
    startTime,
    endTime: endTime < startTime ? startTime : endTime,
    description: cleanText(text(item.description)).slice(0, MAX_DESCRIPTION_LENGTH),
    labels: [
      ...splitLabels(cleanText(text(item.eventtypes))),
      ...splitLabels(cleanText(text(item.agegroups))),
    ],
    venueName: library.name,
    venueZip: library.zip,
    venueStreet: library.street,
    isAllDay: time.trim() === "",
  };
}

export function parseAssabetExml(xml: string): AssabetRawEvent[] {
  const parser = new XMLParser({ cdataPropName: "__cdata", parseTagValue: false });
  const document: unknown = parser.parse(xml);
  const root = (document as { event?: unknown })?.event;
  if (root === undefined) throw new Error("Assabet: response has no <event> root");
  if (root === "" || root === null) return []; // a calendar with nothing upcoming
  const items = (root as { item?: unknown }).item;
  const list = Array.isArray(items) ? items : items ? [items] : [];
  return list
    .map((item) => parseItem(item as Record<string, unknown>))
    .filter((event): event is AssabetRawEvent => event !== null);
}

function toStorytimeEvent(raw: AssabetRawEvent, libraryId: string): StorytimeEvent | null {
  if (CANCELLED_TITLE.test(raw.title)) return null;
  const ageGroups = ageGroupsFromAudienceLabels(raw.labels, `${raw.title} ${raw.description}`);
  if (ageGroups === null) return null; // adult/teen-only
  return {
    id: raw.id,
    libraryId,
    title: raw.title,
    eventType: classifyEventType(raw.labels, `${raw.title} ${raw.description}`),
    ageGroups,
    startTime: raw.startTime,
    endTime: raw.endTime,
    description: raw.description,
    isAllDay: raw.isAllDay,
  };
}

export interface AssabetProviderDeps {
  feeds: Record<string, string>;
  fetchText: (url: string, headers?: Record<string, string>) => Promise<string>;
  findLibraryById: (id: string) => Library | undefined;
  outletsForSystem?: (systemKey: string) => Library[];
  cacheTtlMs?: number;
  now?: () => number;
  persistDir?: string;
}

export function createAssabetProvider(deps: AssabetProviderDeps): EventProvider {
  const loadEvents = createFeedCache({
    load: async (url: string) => parseAssabetExml(await deps.fetchText(url)),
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
          const feed = deps.feeds[systemKey];
          if (!feed) return [];
          let raws: AssabetRawEvent[];
          try {
            raws = await loadEvents(feed);
          } catch (error: unknown) {
            console.error(`Assabet: failed to load ${feed}`, error);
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
                raw.venueName,
                raw.venueZip,
                outlets,
                mainOutlet,
                raw.venueStreet,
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
