import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import { createFeedCache } from "../events/feedCache";
import {
  httpStatusFromError,
  summarizeReachability,
  withLoadReport,
} from "../events/loadReport";
import type { EventProvider } from "../events/eventProvider";
import { probeLibraryFeed } from "../feedProbe";
import type { StorytimeEvent } from "../types";

const URL_A = "https://example.org/feed";
const dirs: string[] = [];
const makeDir = () => {
  const dir = mkdtempSync(path.join(tmpdir(), "feedprobe-"));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

const RANGE = { start: new Date("2026-12-01T00:00:00Z"), end: new Date("2026-12-31T00:00:00Z") };

const event = (id: string): StorytimeEvent => ({
  id,
  libraryId: "CA0017-002",
  title: "Toddler Storytime",
  eventType: "storytime",
  ageGroups: ["toddler"],
  startTime: "2026-12-02T10:00:00",
  endTime: "2026-12-02T10:30:00",
  description: "",
});

/** A provider shaped like the real ones: cache in front, errors swallowed. */
function providerOver(cache: (url: string) => Promise<string[]>): EventProvider {
  return {
    async getEvents() {
      try {
        return (await cache(URL_A)).map(event);
      } catch {
        return [];
      }
    },
  };
}

describe("loadReport helpers", () => {
  test("pulls the upstream status out of fetch error messages", () => {
    expect(httpStatusFromError(new Error("Feed request failed: HTTP 403 for x"))).toBe(403);
    expect(httpStatusFromError(new Error("The operation was aborted due to timeout"))).toBeNull();
    expect(httpStatusFromError("HTTP 500")).toBe(500);
  });

  test("reachable only when every load succeeded; nothing loaded → unknown", () => {
    expect(summarizeReachability({ outcomes: [] }).feedReachable).toBeNull();
    const mixed = summarizeReachability({
      outcomes: [
        { url: "a", ok: true, httpStatus: null, error: null },
        { url: "b", ok: false, httpStatus: 503, error: "HTTP 503" },
      ],
    });
    expect(mixed).toEqual({ feedReachable: false, feedHttpStatus: 503, feedLoads: 2, failedLoads: 1 });
  });
});

describe("feed cache in probe mode (withLoadReport)", () => {
  test("a slow-but-working load is reachable (no separate short pre-fetch)", async () => {
    const load = vi.fn(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      return ["e1", "e2"];
    });
    const cache = createFeedCache({ load });
    const { result, report } = await withLoadReport(() => cache(URL_A));
    expect(result).toEqual(["e1", "e2"]);
    expect(summarizeReachability(report)).toMatchObject({ feedReachable: true, feedLoads: 1 });
  });

  test("a fresh copy from a good load is reachable without refetching", async () => {
    const load = vi.fn(async () => ["e1"]);
    const cache = createFeedCache({ load });
    await cache(URL_A);
    const { report } = await withLoadReport(() => cache(URL_A));
    expect(load).toHaveBeenCalledTimes(1);
    expect(report.outcomes).toEqual([{ url: URL_A, ok: true, httpStatus: null, error: null }]);
  });

  test("stale copy + failing refresh → unreachable, but the stale value is still returned", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    let fail = false;
    const load = vi.fn(async () => {
      if (fail) throw new Error("Feed request failed: HTTP 403 for x");
      return ["good"];
    });
    const cache = createFeedCache({ load, ttlMs: 0, persistDir: makeDir() });
    await cache(URL_A);
    fail = true;

    // Outside a report, SWR serves the stale copy as before.
    expect(await cache(URL_A)).toEqual(["good"]);

    const { result, report } = await withLoadReport(() => cache(URL_A));
    expect(result).toEqual(["good"]);
    expect(summarizeReachability(report)).toMatchObject({ feedReachable: false, feedHttpStatus: 403 });
  });

  test("a stale copy re-marked fresh after a failed refresh is not called reachable", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const persistDir = makeDir();
    const seed = createFeedCache({ load: async () => ["old"], persistDir });
    await seed(URL_A);

    let calls = 0;
    const later = () => Date.now() + 10 * 60_000; // disk copy is now expired
    const cache = createFeedCache({
      load: async () => {
        calls += 1;
        throw new Error("vendor down");
      },
      persistDir,
      ttlMs: 60_000,
      now: later,
    });
    // SWR: serves the expired disk copy and refreshes in the background
    // (which fails). The memory entry now looks fresh for a minute.
    expect(await cache(URL_A)).toEqual(["old"]);
    await new Promise((resolve) => setTimeout(resolve, 5));

    const { result, report } = await withLoadReport(() => cache(URL_A));
    expect(result).toEqual(["old"]);
    // Not trusted as fresh; and within the negative-cache window the probe
    // reports the remembered failure instead of hammering the vendor again.
    expect(calls).toBe(1);
    expect(summarizeReachability(report).feedReachable).toBe(false);
  });

  test("negative cache: a failed load is not retried for failureTtlMs, then is", async () => {
    let clock = Date.now();
    let fail = true;
    const load = vi.fn(async () => {
      if (fail) throw new Error("Feed request failed: HTTP 503 for x");
      return ["ok"];
    });
    const cache = createFeedCache({ load, failureTtlMs: 30_000, now: () => clock });

    await expect(cache(URL_A)).rejects.toThrow("HTTP 503");
    await expect(cache(URL_A)).rejects.toThrow("HTTP 503"); // user request: no refetch
    const { report } = await withLoadReport(() => cache(URL_A).catch(() => []));
    expect(summarizeReachability(report)).toMatchObject({ feedReachable: false, feedHttpStatus: 503 });
    expect(load).toHaveBeenCalledTimes(1);

    clock += 31_000;
    fail = false;
    expect(await cache(URL_A)).toEqual(["ok"]);
    expect(load).toHaveBeenCalledTimes(2);
  });

  test("negative cache: SWR does not start a background refresh inside the window", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    let clock = Date.now();
    let fail = false;
    const load = vi.fn(async () => {
      if (fail) throw new Error("down");
      return ["v"];
    });
    const cache = createFeedCache({ load, ttlMs: 1000, failureTtlMs: 120_000, now: () => clock });
    await cache(URL_A);
    fail = true;
    clock += 2000;
    expect(await cache(URL_A)).toEqual(["v"]); // stale served, refresh fails in background
    await new Promise((resolve) => setTimeout(resolve, 5));
    clock += 65_000; // past the SWR grace minute, still inside the 120 s failure window
    expect(await cache(URL_A)).toEqual(["v"]);
    expect(load).toHaveBeenCalledTimes(2);
  });

  test("no copy at all + failing load → the cache still throws", async () => {
    const cache = createFeedCache<string[]>({
      load: async () => {
        throw new Error("down");
      },
    });
    await expect(withLoadReport(() => cache(URL_A))).rejects.toThrow("down");
  });
});

describe("probeLibraryFeed", () => {
  test("reachable feed → counts and distributions", async () => {
    const cache = createFeedCache({ load: async () => ["a", "b", "c"] });
    const probe = await probeLibraryFeed({
      provider: providerOver(cache),
      libraryId: "CA0017-002",
      range: RANGE,
      rangeDays: 30,
    });
    expect(probe).toMatchObject({
      feedReachable: true,
      feedHttpStatus: null,
      eventCount: 3,
      byEventType: { storytime: 3 },
      byAgeGroup: { toddler: 3 },
    });
    expect(probe.nextEvent?.id).toBe("a");
  });

  test("blocked feed → unreachable with eventCount null, never 0", async () => {
    const cache = createFeedCache<string[]>({
      load: async () => {
        throw new Error("Feed request failed: HTTP 403 for https://example.org/feed");
      },
    });
    const onUnreachable = vi.fn();
    const probe = await probeLibraryFeed({
      provider: providerOver(cache),
      libraryId: "CA0017-002",
      range: RANGE,
      rangeDays: 30,
      onUnreachable,
    });
    expect(probe).toMatchObject({
      feedReachable: false,
      feedHttpStatus: 403,
      eventCount: null,
      byEventType: {},
      nextEvent: null,
    });
    expect(onUnreachable).toHaveBeenCalledWith(
      expect.objectContaining({ failedLoads: 1, feedLoads: 1 }),
    );
  });

  test("counts every outlet as its own page shows it, from the verified cache (no extra loads)", async () => {
    const load = vi.fn(async () => ["main-1", "branch-1", "branch-2"]);
    const cache = createFeedCache({ load });
    // Main outlet quiet, branch busy: the artifact S13 used to inherit.
    const outletOf = (id: string) => (id.startsWith("main") ? "NJ0252-002" : "NJ0252-003");
    const provider: EventProvider = {
      async getEvents(ids) {
        const all = await cache(URL_A);
        return all
          .filter((id) => ids.includes(outletOf(id)))
          .map((id) => ({ ...event(id), libraryId: outletOf(id) }));
      },
    };
    const probe = await probeLibraryFeed({
      provider,
      libraryId: "NJ0252-002",
      outletIds: ["NJ0252-002", "NJ0252-003"],
      range: RANGE,
      rangeDays: 30,
    });
    expect(probe.eventCount).toBe(1);
    expect(probe.outletEventCounts).toEqual({ "NJ0252-002": 1, "NJ0252-003": 2 });
    expect(probe.feedLoads).toBe(1); // one URL, however many reads
    expect(load).toHaveBeenCalledTimes(1);
  });

  test("a load failing during per-outlet counting discards the counts (never a known 0)", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    let calls = 0;
    const provider: EventProvider = {
      async getEvents(ids) {
        calls += 1;
        // The probed outlet loads fine; a second feed used by the
        // multi-outlet view fails.
        const cache = calls === 1 ? good : bad;
        try {
          return (await cache(URL_A)).map((id) => ({ ...event(id), libraryId: ids[0] }));
        } catch {
          return [];
        }
      },
    };
    const good = createFeedCache({ load: async () => ["a"] });
    const bad = createFeedCache<string[]>({
      load: async () => {
        throw new Error("HTTP 503");
      },
    });
    const probe = await probeLibraryFeed({
      provider,
      libraryId: "CA0017-002",
      outletIds: ["CA0017-002", "CA0017-003"],
      range: RANGE,
      rangeDays: 30,
    });
    expect(probe.feedReachable).toBe(false);
    expect(probe.outletEventCounts).toBeNull();
    expect(probe.eventCount).toBeNull();
  });

  test("no per-outlet counts when unreachable or no outlets given", async () => {
    const failing = createFeedCache<string[]>({
      load: async () => {
        throw new Error("down");
      },
    });
    const down = await probeLibraryFeed({
      provider: providerOver(failing),
      libraryId: "CA0017-002",
      outletIds: ["CA0017-002", "CA0017-003"],
      range: RANGE,
      rangeDays: 30,
    });
    expect(down.outletEventCounts).toBeNull();
    const up = await probeLibraryFeed({
      provider: providerOver(createFeedCache({ load: async () => ["a"] })),
      libraryId: "CA0017-002",
      range: RANGE,
      rangeDays: 30,
    });
    expect(up.outletEventCounts).toBeNull();
  });

  test("a provider that loads nothing is unknown (null), not unreachable", async () => {
    const onUnreachable = vi.fn();
    const probe = await probeLibraryFeed({
      provider: { getEvents: async () => [] },
      libraryId: "CA0017-002",
      range: RANGE,
      rangeDays: 30,
      onUnreachable,
    });
    expect(probe.feedReachable).toBeNull();
    expect(probe.eventCount).toBeNull();
    expect(onUnreachable).not.toHaveBeenCalled();
  });
});
