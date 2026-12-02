export interface MissingFeeds {
  /** Verified by a human: the library publishes no online calendar. */
  noPublicCalendar: string[];
  /** Calendar status unknown or not connected yet. */
  notConnected: string[];
}

/**
 * Splits in-scope libraries without a feed into the two honest notices
 * the finder shows. Order of `withoutFeed` is preserved.
 */
export function partitionMissingFeeds(
  withoutFeed: readonly string[],
  withoutPublicCalendar: readonly string[],
  inScope: ReadonlySet<string>,
): MissingFeeds {
  const noCalendar = new Set(withoutPublicCalendar);
  const scoped = withoutFeed.filter((id) => inScope.has(id));
  return {
    noPublicCalendar: scoped.filter((id) => noCalendar.has(id)),
    notConnected: scoped.filter((id) => !noCalendar.has(id)),
  };
}
