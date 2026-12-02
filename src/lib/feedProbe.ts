import type { DateRange, EventProvider } from "./events/eventProvider";
import { summarizeReachability, withLoadReport } from "./events/loadReport";
import type { StorytimeEvent } from "./types";

export interface FeedProbe {
  rangeDays: number;
  /** True only when every live feed load behind this listing succeeded. */
  feedReachable: boolean;
  /** Upstream HTTP status of a failed load, when it carried one. */
  feedHttpStatus: number | null;
  feedLoads: number;
  failedLoads: number;
  /** null when unreachable: an unloaded feed was not counted, so it is not 0. */
  eventCount: number | null;
  byEventType: Record<string, number>;
  byAgeGroup: Record<string, number>;
  nextEvent: StorytimeEvent | null;
}

export interface FeedProbeInput {
  provider: EventProvider;
  libraryId: string;
  range: DateRange;
  rangeDays: number;
  onUnreachable?: (detail: { failedLoads: number; feedLoads: number; errors: string[] }) => void;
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
 * never reported as "0 events".
 */
export async function probeLibraryFeed(input: FeedProbeInput): Promise<FeedProbe> {
  const { result: events, report } = await withLoadReport(() =>
    input.provider.getEvents([input.libraryId], input.range),
  );
  const { feedReachable, feedHttpStatus, feedLoads, failedLoads } = summarizeReachability(report);
  const reachable = feedReachable === true;
  if (!reachable) {
    input.onUnreachable?.({
      failedLoads,
      feedLoads,
      errors: report.outcomes.flatMap((outcome) => (outcome.error ? [outcome.error] : [])),
    });
  }
  return {
    rangeDays: input.rangeDays,
    feedReachable: reachable,
    feedHttpStatus,
    feedLoads,
    failedLoads,
    eventCount: reachable ? events.length : null,
    byEventType: reachable ? distribution(events, (event) => [event.eventType]) : {},
    byAgeGroup: reachable ? distribution(events, (event) => event.ageGroups) : {},
    nextEvent: reachable ? (events[0] ?? null) : null,
  };
}
