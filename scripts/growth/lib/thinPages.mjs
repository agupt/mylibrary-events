/**
 * S13: thin-page share (docs/growth-agent/phase1-impact.md §1 S13).
 *
 * Joins the page manifest (from `src/lib/seo/pages.ts` via pageManifest.ts)
 * with the latest S5 reading per system. A signal only: AdSense is parked.
 *
 * Measured per OUTLET, not per system: a library page lists its own outlet's
 * events, a city page the events of the outlets it shows.
 *
 * - An outlet's count is known when its system's latest reading carries
 *   `outletCounts30d` (each outlet requested alone — what its page lists),
 *   or, for older readings without it, only for the probed outlet itself
 *   (`eventCount30d` is that outlet's count). Every other outlet is unknown.
 * - A page is non-zero when any of its outlets has a known count > 0; zero
 *   only when every one of its outlets has a known count of 0; otherwise
 *   unprobed (unknown). **Unprobed pages are never counted as 0.**
 * - Shares are over probed pages only (null when none are probed).
 *
 * This replaces the old system-level proxy, under which every page of a
 * system inherited its main outlet's count (a quiet main outlet zeroed busy
 * branches: NJ0252, OH0057, MI0424 had 96–200 branch events in 30 days).
 *
 * Pure: no I/O, no clock.
 */

/** A reading older than this is stale and treated as unknown. */
export const MAX_READING_AGE_DAYS = 14;
const MS_PER_DAY = 24 * 60 * 60 * 1000;

const isCount = (value) => Number.isInteger(value) && value >= 0;

/**
 * Latest usable S5 reading per system across snapshot history.
 * Failed probes (null count) never overwrite an earlier good reading;
 * readings older than `maxAgeDays` before `today` are dropped.
 *
 * @param {{date: string, S5?: {probes?: object[]}}[]} snapshots any order
 * @param {{ today: string, maxAgeDays?: number }} options
 * @returns {Map<string, {outlet: string|null, eventCount30d: number,
 *   outletCounts30d: Record<string, number>|null, date: string}>}
 */
export function latestReadingsBySystem(snapshots, { today, maxAgeDays = MAX_READING_AGE_DAYS }) {
  const cutoff = Date.parse(`${today}T00:00:00Z`) - maxAgeDays * MS_PER_DAY;
  const ordered = [...snapshots]
    .filter((s) => typeof s?.date === "string" && Date.parse(`${s.date}T00:00:00Z`) >= cutoff)
    .sort((a, b) => a.date.localeCompare(b.date));

  const entries = ordered.flatMap((snapshot) =>
    (Array.isArray(snapshot.S5?.probes) ? snapshot.S5.probes : [])
      .filter((p) => isCount(p.eventCount30d))
      .map((p) => [
        p.system,
        {
          outlet: typeof p.outlet === "string" ? p.outlet : null,
          eventCount30d: p.eventCount30d,
          outletCounts30d:
            p.outletCounts30d && typeof p.outletCounts30d === "object" ? p.outletCounts30d : null,
          date: snapshot.date,
        },
      ]),
  );
  return new Map(entries); // later dates win
}

/** The known 30-day count for one outlet, or undefined when unknown. */
export function outletCount(outlet, readings) {
  const reading = readings.get(outlet.split("-")[0]);
  if (reading === undefined) return undefined;
  if (reading.outletCounts30d !== null) {
    const count = reading.outletCounts30d[outlet];
    return isCount(count) ? count : undefined;
  }
  return reading.outlet === outlet ? reading.eventCount30d : undefined;
}

/** "zero" | "nonzero" | "unknown" for one page. */
export function classifyPage(page, readings) {
  const outlets = Array.isArray(page.outlets) ? page.outlets : [];
  const known = outlets
    .map((outlet) => outletCount(outlet, readings))
    .filter((count) => count !== undefined);
  if (known.some((count) => count > 0)) return "nonzero";
  if (known.length > 0 && known.length === outlets.length) return "zero";
  return "unknown";
}

const ratioOrNull = (part, whole) => (whole > 0 ? part / whole : null);

/**
 * Builds the S13 block.
 * @param {{path: string, type: string, systems: string[], outlets: string[]}[]} manifest
 * @param {Map<string, object>} readings from latestReadingsBySystem
 * @param {{ indexedPaths?: Set<string>|null }} [options] paths known indexed
 *   (F4 sample); without them `indexedZeroEventShare` is null
 */
export function computeThinPages(manifest, readings, { indexedPaths = null } = {}) {
  const classified = manifest.map((page) => ({ page, kind: classifyPage(page, readings) }));
  const tally = (rows) => ({
    zero: rows.filter((r) => r.kind === "zero").length,
    probed: rows.filter((r) => r.kind !== "unknown").length,
  });

  const all = tally(classified);
  const indexed =
    indexedPaths instanceof Set
      ? tally(classified.filter((r) => indexedPaths.has(r.page.path)))
      : null;

  return {
    status: "ok",
    pages: manifest.length,
    zeroEventPages: all.zero,
    zeroEventShare: ratioOrNull(all.zero, all.probed),
    indexedZeroEventShare: indexed ? ratioOrNull(indexed.zero, indexed.probed) : null,
    unprobedPages: manifest.length - all.probed,
  };
}
