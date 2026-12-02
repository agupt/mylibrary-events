import { z } from "zod";
import { apiError, apiSuccess } from "@/lib/apiResponse";
import { coverageForLibrary } from "@/lib/coverage";
import { getAllLibraries } from "@/lib/data/directory";
import { getEventProvider } from "@/lib/events";
import { getFeedEntry, getFeedRegistry } from "@/lib/events/calendarFeeds";
import { probeLibraryFeed } from "@/lib/feedProbe";

const PROBE_RANGE_DAYS = 30;
const MS_PER_DAY = 24 * 60 * 60 * 1000;
const ANALYSIS_EDGE_CACHE_SECONDS = 300;

const idSchema = z
  .string()
  .regex(/^[A-Z0-9]+-[0-9]+$/, "Invalid library id (expected e.g. CA0081-002).");

/**
 * Coverage + live-feed analysis for one library:
 * GET /api/libraries/CA0081-002/analysis
 *
 * The probe runs the real provider (60 s fetch timeout, browser UA) and
 * awaits a live load when the cached copy is not fresh, so a slow vendor
 * (LibraryCalendar iCal, ~45 s) can make this request take up to ~60 s.
 */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const parsedId = idSchema.safeParse(id);
  if (!parsedId.success) {
    return apiError(parsedId.error.issues[0].message, 400);
  }

  const library = getAllLibraries().find((l) => l.id === parsedId.data);
  if (!library) {
    return apiError(`No library with id "${parsedId.data}".`, 404);
  }

  const coverage = coverageForLibrary(library, getFeedRegistry());
  const feedEntry = getFeedEntry(coverage.systemKey);
  const systemOutlets = getAllLibraries().filter(
    (l) => l.id.split("-")[0] === coverage.systemKey,
  );

  const base = {
    library,
    system: {
      key: coverage.systemKey,
      name: library.system,
      outlets: systemOutlets.length,
    },
    coverage: {
      status: coverage.status,
      vendor: coverage.vendor ?? null,
      feedUrl: feedEntry?.url ?? null,
      note: feedEntry?.note ?? null,
    },
  };

  if (coverage.status !== "active") {
    return apiSuccess({ ...base, probe: null });
  }

  const start = new Date();
  const end = new Date(start.getTime() + PROBE_RANGE_DAYS * MS_PER_DAY);
  try {
    const probe = await probeLibraryFeed({
      provider: getEventProvider(),
      libraryId: library.id,
      outletIds: systemOutlets.map((outlet) => outlet.id),
      range: { start, end },
      rangeDays: PROBE_RANGE_DAYS,
      onUnreachable: (detail) =>
        console.error(`Analysis: feed for ${library.id} unreachable`, detail),
      onCountsUnavailable: (reason) =>
        console.warn(`Analysis: no per-outlet counts for ${coverage.systemKey}: ${reason}`),
    });
    // Live probes are expensive (up to ~60 s of vendor load + attribution):
    // let the edge serve repeats. The observer's per-day ?observer= param
    // keeps its own reading fresh.
    return apiSuccess({ ...base, probe }, ANALYSIS_EDGE_CACHE_SECONDS);
  } catch (error: unknown) {
    console.error(`Analysis probe failed for ${library.id}`, error);
    return apiSuccess({
      ...base,
      probe: {
        rangeDays: PROBE_RANGE_DAYS,
        feedReachable: false,
        feedHttpStatus: null,
        error: "Feed probe failed.",
      },
    });
  }
}
