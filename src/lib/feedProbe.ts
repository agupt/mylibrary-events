import type { DateRange, EventProvider } from "./events/eventProvider";
import { summarizeReachability, withLoadReport } from "./events/loadReport";
import { countEventsPerOutlet } from "./outletCounts";
import type { StorytimeEvent } from "./types";

export interface FeedProbe {
  rangeDays: number;
  /**
   * true only when every live feed load behind this listing succeeded;
   * false when any failed; null when the provider attempted no load at all
   * (nothing to judge — unknown, not unreachable).
   */
  feedReachable: boolean | null;
  /** Upstream HTTP status of a failed load, when it carried one. */
  feedHttpStatus: number | null;
  /** Distinct feed URLs loaded (paged adapters load several). */
  feedLoads: number;
  failedLoads: number;
  /** null unless reachable: an unloaded feed was not counted, so it is not 0. */
  eventCount: number | null;
  byEventType: Record<string, number>;
  byAgeGroup: Record<string, number>;
  nextEvent: StorytimeEvent | null;
  /**
   * Events per outlet of the system (see outletCounts.ts): 0 = that
   * outlet's page lists nothing (exact); n > 0 = it lists at least n.
   * null when not reachable or no outlets were given. Outlets past the
   * zero re-check cap are absent (unknown to S13, never 0).
   */
  outletEventCounts: Record<string, number> | null;
}

export interface FeedProbeInput {
  provider: EventProvider;
  libraryId: string;
  /** Every outlet of the library's system, for `outletEventCounts`. */
  outletIds?: string[];
  range: DateRange;
  rangeDays: number;
  onUnreachable?: (detail: { failedLoads: number; feedLoads: number; errors: string[] }) => void;
  onCountsUnavailable?: (reason: string) => void;
}

function distribution(
  events: StorytimeEvent[],
  keysOf: (event: StorytimeEvent) => string[],
): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const event of events) {
    for (const key of keysOf(event)) {
      counts[key] = (counts[key] ?? 0) + 1;
    }
  }
  return counts;
}

/**
 * Runs the real provider for one library and derives reachability from its
 * own feed loads (same fetch, timeout and User-Agent as user traffic), so a
 * slow-but-working feed is never reported unreachable and a failing one is
 * never reported as "0 events". The per-outlet counting runs inside the same
 * load report: if any load in the whole probe failed, nothing is counted, so
 * a transient failure can never become a known 0 for S13.
 */
export async function probeLibraryFeed(input: FeedProbeInput): Promise<FeedProbe> {
  const { result, report } = await withLoadReport(async () => {
    const events = await input.provider.getEvents([input.libraryId], input.range);
    const perOutlet =
      input.outletIds && input.outletIds.length > 0
        ? await countEventsPerOutlet(input.provider, input.outletIds, input.range, {
            [input.libraryId]: events.length,
          })
        : null;
    return { events, perOutlet };
  });
  const { feedReachable, feedHttpStatus, feedLoads, failedLoads } = summarizeReachability(report);
  const reachable = feedReachable === true;
  if (feedReachable === false) {
    input.onUnreachable?.({
      failedLoads,
      feedLoads,
      errors: report.outcomes.flatMap((outcome) => (outcome.error ? [outcome.error] : [])),
    });
  }
  if (reachable && result.perOutlet && result.perOutlet.skipped > 0) {
    input.onCountsUnavailable?.(
      `${result.perOutlet.skipped} zero-bucket outlets not re-counted (cap); left unknown`,
    );
  }
  const { events } = result;
  return {
    rangeDays: input.rangeDays,
    feedReachable,
    feedHttpStatus,
    feedLoads,
    failedLoads,
    eventCount: reachable ? events.length : null,
    byEventType: reachable ? distribution(events, (event) => [event.eventType]) : {},
    byAgeGroup: reachable ? distribution(events, (event) => event.ageGroups) : {},
    nextEvent: reachable ? (events[0] ?? null) : null,
    outletEventCounts: reachable ? (result.perOutlet?.counts ?? null) : null,
  };
}
