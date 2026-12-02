import { describe, expect, test, vi } from "vitest";
import type { EventProvider } from "../events/eventProvider";
import { createLibcalRssProvider } from "../events/libcal/rssProvider";
import { namesOverlap } from "../events/nameMatch";
import { countEventsPerOutlet } from "../outletCounts";
import type { Library, StorytimeEvent } from "../types";

const RANGE = { start: new Date("2026-12-01T00:00:00"), end: new Date("2026-12-31T00:00:00") };
const outletIds = (n: number) =>
  Array.from({ length: n }, (_, i) => `NY0778-${String(i + 2).padStart(3, "0")}`);

const event = (id: string, libraryId: string): StorytimeEvent => ({
  id,
  libraryId,
  title: "Storytime",
  eventType: "storytime",
  ageGroups: ["toddler"],
  startTime: "2026-12-02T10:00:00",
  endTime: "2026-12-02T10:30:00",
  description: "",
});

/**
 * Set-independent attribution (like LibCal RSS): each feed event belongs
 * to a branch or to none ("floating"); floating events go to the lowest
 * requested id.
 */
function bestMatchProvider(feed: Array<{ id: string; branch: string | null }>): EventProvider {
  return {
    async getEvents(ids) {
      const lowest = [...ids].sort()[0];
      return feed.flatMap((item) => {
        if (item.branch === null) return [event(item.id, lowest)];
        return ids.includes(item.branch) ? [event(item.id, item.branch)] : [];
      });
    },
  };
}

/** First-match attribution among the REQUESTED outlets (Communico/BPL style). */
function firstMatchProvider(
  outlets: Array<{ id: string; name: string }>,
  feed: Array<{ id: string; location: string }>,
): EventProvider {
  return {
    async getEvents(ids) {
      const requested = outlets.filter((outlet) => ids.includes(outlet.id));
      return feed.flatMap((item) => {
        const match = requested.find((outlet) => namesOverlap(item.location, outlet.name));
        return match ? [event(item.id, match.id)] : [];
      });
    },
  };
}

/** Ground truth: every outlet requested alone. */
async function pageCounts(provider: EventProvider, ids: string[]) {
  const counts: Record<string, number> = {};
  for (const id of ids) counts[id] = (await provider.getEvents([id], RANGE)).length;
  return counts;
}

describe("countEventsPerOutlet", () => {
  test("zero is exact and non-zero never overstates the page (floating events)", async () => {
    const ids = outletIds(6);
    const provider = bestMatchProvider([
      { id: "a", branch: ids[1] },
      { id: "b", branch: ids[1] },
      { id: "f1", branch: null },
    ]);
    const truth = await pageCounts(provider, ids);
    const { counts } = await countEventsPerOutlet(provider, ids, RANGE);
    for (const id of ids) {
      expect(counts?.[id] === 0).toBe(truth[id] === 0);
      expect(counts?.[id]).toBeLessThanOrEqual(truth[id]);
    }
  });

  test("first-match adapters: a 'Flatbush' page is not reported 0 when East Flatbush took its events", async () => {
    const outlets = [
      { id: "NY0004-023", name: "East Flatbush" },
      { id: "NY0004-025", name: "Flatbush" },
      { id: "NY0004-030", name: "Greenpoint" },
    ];
    const provider = firstMatchProvider(outlets, [
      { id: "e1", location: "East Flatbush Library" },
      { id: "e2", location: "East Flatbush Library" },
    ]);
    const ids = outlets.map((outlet) => outlet.id);
    const truth = await pageCounts(provider, ids);
    expect(truth).toEqual({ "NY0004-023": 2, "NY0004-025": 2, "NY0004-030": 0 });

    const { counts } = await countEventsPerOutlet(provider, ids, RANGE);
    expect(counts).toEqual(truth); // the zero bucket of -025 was re-counted alone
  });

  test("known single-outlet counts are reused, not re-fetched", async () => {
    const ids = outletIds(3);
    const provider = bestMatchProvider([{ id: "a", branch: ids[2] }]);
    const getEvents = vi.spyOn(provider, "getEvents");
    const result = await countEventsPerOutlet(provider, ids, RANGE, { [ids[0]]: 0 });
    expect(result.counts).toEqual({ [ids[0]]: 0, [ids[1]]: 0, [ids[2]]: 1 });
    expect(getEvents).toHaveBeenCalledTimes(2); // together + ids[1]
  });

  test("zero re-checks are capped; outlets past the cap are left out (unknown), never 0", async () => {
    const ids = outletIds(10);
    const provider = bestMatchProvider([{ id: "a", branch: ids[9] }]);
    const result = await countEventsPerOutlet(provider, ids, RANGE, {}, 3);
    expect(result.skipped).toBe(6);
    expect(Object.keys(result.counts ?? {})).toHaveLength(4);
    expect(result.calls).toBe(4);
  });

  test("empty input → null", async () => {
    expect((await countEventsPerOutlet(bestMatchProvider([]), [], RANGE)).counts).toBeNull();
  });

  test("cost bound at NYPL scale: 90 outlets × 3000 events, busy branches → 1 call", async () => {
    const ids = outletIds(90);
    const provider = bestMatchProvider(
      Array.from({ length: 3000 }, (_, i) => ({ id: `e${i}`, branch: ids[i % 90] })),
    );
    const getEvents = vi.spyOn(provider, "getEvents");
    const result = await countEventsPerOutlet(provider, ids, RANGE);
    expect(getEvents).toHaveBeenCalledTimes(1);
    expect(result.counts).toEqual(await pageCounts(provider, ids));
  });

  test("time bound with the real LibCal attribution: 90 outlets × 3000 events", async () => {
    const outlets: Library[] = outletIds(90).map((id, i) => ({
      id,
      name: `Branch ${String.fromCharCode(65 + (i % 26))}${Math.floor(i / 26)} Library`,
      system: "Big System",
      address: "1 Main St",
      city: "City",
      state: "NY",
      zipCode: "10001",
      coordinates: { latitude: 40.7, longitude: -74 },
    }));
    const items = Array.from({ length: 3000 }, (_, i) => {
      const branch = outlets[i % 90].name.replace(" Library", "");
      return `<item><title>Storytime ${i}</title><libcal:eventid>${i}</libcal:eventid><libcal:date>2026-12-${String((i % 28) + 1).padStart(2, "0")}</libcal:date><libcal:start>10:00:00</libcal:start><libcal:audience>Preschool</libcal:audience><libcal:campus>${branch}</libcal:campus><libcal:location>${branch}- Room</libcal:location></item>`;
    });
    const xml = `<rss><channel>${items.join("")}</channel></rss>`;
    const byId = new Map(outlets.map((library) => [library.id, library]));
    const provider = createLibcalRssProvider({
      feeds: { NY0778: "https://big.libcal.com/rss.php?m=month&cid=1" },
      fetchText: async () => xml,
      findLibraryById: (id) => byId.get(id),
      outletCountForSystem: () => 90,
      outletsForSystem: () => outlets,
    });
    await provider.getEvents([outlets[0].id], RANGE); // warm the cache (parse once)

    const started = performance.now();
    const result = await countEventsPerOutlet(provider, outlets.map((o) => o.id), RANGE);
    const elapsed = performance.now() - started;

    expect(result.calls).toBe(1);
    expect(Object.values(result.counts ?? {}).reduce((a, b) => a + b, 0)).toBe(3000);
    expect(elapsed).toBeLessThan(1500);
  });
});
