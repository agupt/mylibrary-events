import { AsyncLocalStorage } from "node:async_hooks";

/**
 * Feed-load reporting for diagnostics (/api/libraries/<id>/analysis).
 *
 * Reachability must mean "the real provider could load the feed", not "a
 * separate pre-fetch with a different timeout and User-Agent succeeded" —
 * that pre-fetch gave false "unreachable" for slow-but-fine feeds
 * (LibraryCalendar iCal: 3 MB in ~45 s against an 8 s probe timeout).
 *
 * Running a provider call inside `withLoadReport` switches every feed cache
 * it touches into probe mode: a value is only reported as `ok` when it came
 * from a successful live load (fresh cache from a good refresh, or a refresh
 * awaited right now). Stale-while-revalidate copies are still returned, so
 * the caller can count them, but a failed refresh is reported as a failure.
 * Outside `withLoadReport` the cache behaves exactly as before.
 */

export interface FeedLoadOutcome {
  url: string;
  ok: boolean;
  /** Upstream HTTP status when the failure carried one ("HTTP 403"). */
  httpStatus: number | null;
  error: string | null;
}

export interface LoadReport {
  outcomes: FeedLoadOutcome[];
}

export interface Reachability {
  /** null when no feed load was attempted at all (nothing to judge). */
  feedReachable: boolean | null;
  feedHttpStatus: number | null;
  /** Number of feed URLs loaded (paged adapters load several). */
  feedLoads: number;
  failedLoads: number;
}

const storage = new AsyncLocalStorage<LoadReport>();

/** The report collecting loads for the current async context, if any. */
export function currentLoadReport(): LoadReport | undefined {
  return storage.getStore();
}

/** Runs `fn` with load reporting on and returns its result plus the report. */
export async function withLoadReport<T>(
  fn: () => Promise<T>,
): Promise<{ result: T; report: LoadReport }> {
  const report: LoadReport = { outcomes: [] };
  const result = await storage.run(report, fn);
  return { result, report };
}

const HTTP_STATUS_IN_MESSAGE = /\bHTTP (\d{3})\b/;

/** Pulls "HTTP 403" out of a fetch error message, if present. */
export function httpStatusFromError(error: unknown): number | null {
  const message = error instanceof Error ? error.message : String(error ?? "");
  const match = message.match(HTTP_STATUS_IN_MESSAGE);
  return match ? Number(match[1]) : null;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error ?? "unknown error");
}

export function successOutcome(url: string): FeedLoadOutcome {
  return { url, ok: true, httpStatus: null, error: null };
}

export function failureOutcome(url: string, error: unknown): FeedLoadOutcome {
  return { url, ok: false, httpStatus: httpStatusFromError(error), error: errorMessage(error) };
}

/**
 * Reachable only when every load succeeded. One failed page of a paged
 * adapter means the listing is incomplete, so it is reported, not hidden.
 */
export function summarizeReachability(report: LoadReport): Reachability {
  if (report.outcomes.length === 0) {
    return { feedReachable: null, feedHttpStatus: null, feedLoads: 0, failedLoads: 0 };
  }
  // One probe may read the same URL several times (one call per outlet
  // view); count each URL once, failed if any read of it failed.
  const urls = new Set(report.outcomes.map((outcome) => outcome.url));
  const failed = report.outcomes.filter((outcome) => !outcome.ok);
  const failedUrls = new Set(failed.map((outcome) => outcome.url));
  return {
    feedReachable: failedUrls.size === 0,
    feedHttpStatus: failed.find((outcome) => outcome.httpStatus !== null)?.httpStatus ?? null,
    feedLoads: urls.size,
    failedLoads: failedUrls.size,
  };
}
