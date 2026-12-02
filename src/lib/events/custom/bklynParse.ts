import type { StorytimeEvent } from "../../types";
import { classifyEventType, mapAudiencesToAgeGroups } from "../classify";
import { toWallClock } from "../time";

/**
 * Brooklyn Public Library search API parsing (see bklynProvider.ts).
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

const MAX_DESCRIPTION_LENGTH = 280;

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
  grouped?: {
    ss_grouping?: {
      matches?: number;
      groups?: Array<{ doclist?: { docs?: BklynDoc[] } }>;
    };
  };
  response?: { numFound?: number };
}

/**
 * Parses one search page. Throws on an error-shaped or unrecognised body
 * (e.g. HTTP 200 `{"error": "no connection"}`) so the feed cache keeps the
 * last good copy and /analysis reports the feed unreachable — a broken API
 * must never read as "0 events". Well-formed empty pages are empty, not
 * errors: `groups: []` (past the last page, or no matches), and a body
 * that reports zero matches without a `groups` array (`matches: 0` or
 * `response.numFound: 0`).
 */
export function parseBklynResponse(json: string): BklynDoc[] {
  const parsed = JSON.parse(json) as BklynSearchResponse | null;
  const grouping = parsed?.grouped?.ss_grouping;
  const groups = grouping?.groups;
  if (Array.isArray(groups)) return groups.flatMap((group) => group.doclist?.docs ?? []);
  if (grouping?.matches === 0 || parsed?.response?.numFound === 0) return [];
  const reason =
    parsed && typeof parsed === "object" && "error" in parsed
      ? `API error: ${String(parsed.error)}`
      : "unrecognised response shape";
  throw new Error(`BPL search ${reason}`);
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
