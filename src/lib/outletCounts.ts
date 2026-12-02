import type { DateRange, EventProvider } from "./events/eventProvider";

/**
 * Per-outlet event counts for a whole system, for S13's zero / non-zero
 * page classification — without one getEvents call per outlet, which cost
 * O(outlets²) attribution work per /analysis request (NYPL: 94 outlets,
 * ~8.5 s on a warm cache).
 *
 * One call with every outlet requested buckets the events by `libraryId`.
 * A single-outlet page can only show MORE than its bucket, never less:
 *  - events no branch claims ("floating") go to the lowest requested
 *    outlet in a multi-outlet call, but to whichever outlet is alone;
 *  - first-match adapters (libraries.find(namesOverlap)) give an event
 *    whose location names two outlets ("East Flatbush" ⊃ "Flatbush") to
 *    the first in a multi-outlet call, but to either one alone.
 * An event bucketed to outlet o is still attributed to o when o is alone,
 * so bucket(o) > 0 ⇒ page(o) > 0. A zero bucket proves nothing, so every
 * zero-bucket outlet is re-counted alone (exact), up to a cap; outlets
 * past the cap are left out (unknown to S13, never 0).
 *
 * Result per outlet: 0 means the page lists nothing (exact); n > 0 means
 * the page lists at least n (exact for adapters whose attribution does not
 * depend on the requested set, e.g. LibCal RSS).
 *
 * Cost: 1 multi-outlet call + one call per zero-bucket outlet (≤ cap).
 */
export const MAX_ZERO_RECHECKS = 40;

export interface OutletCountResult {
  counts: Record<string, number> | null;
  calls: number;
  /** Zero-bucket outlets not re-counted because of the cap (left out). */
  skipped: number;
}

export async function countEventsPerOutlet(
  provider: EventProvider,
  outletIds: string[],
  range: DateRange,
  /** Single-outlet counts already known (e.g. the probed outlet). */
  known: Record<string, number> = {},
  maxZeroRechecks: number = MAX_ZERO_RECHECKS,
): Promise<OutletCountResult> {
  const sorted = [...new Set(outletIds)].sort();
  if (sorted.length === 0) return { counts: null, calls: 0, skipped: 0 };

  let calls = 1;
  const together = await provider.getEvents(sorted, range);
  const bucket = new Map(sorted.map((id) => [id, 0]));
  for (const event of together) {
    const current = bucket.get(event.libraryId);
    if (current !== undefined) bucket.set(event.libraryId, current + 1);
  }

  const counts: Record<string, number> = {};
  let skipped = 0;
  let rechecks = 0;
  for (const id of sorted) {
    const bucketed = bucket.get(id) ?? 0;
    if (known[id] !== undefined) {
      counts[id] = known[id];
    } else if (bucketed > 0) {
      counts[id] = bucketed;
    } else if (rechecks < maxZeroRechecks) {
      rechecks += 1;
      calls += 1;
      counts[id] = (await provider.getEvents([id], range)).length;
    } else {
      skipped += 1;
    }
  }
  return { counts, calls, skipped };
}
