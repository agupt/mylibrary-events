import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, test, vi } from "vitest";
import {
  LIBCAL_RSS_ITEM_CAP,
  MAX_CALENDARS_PER_FEED,
  calendarUrls,
  createLibcalRssProvider,
} from "../events/libcal/rssProvider";
import { bestNameMatch } from "../events/nameMatch";
import { parseLibcalRss } from "../events/libcal/parseLibcalRss";
import type { Library } from "../types";

// NCW Libraries (WA0062): one LibCal calendar per branch, campus = town name,
// location = "<TOWN>- <room>". Trimmed from the live feed, 2026-12-01.
const NCW_XML = readFileSync(
  path.join(import.meta.dirname, "fixtures/libcalNcwBranches-2026-12.xml"),
  "utf8",
);
const BOOKMOBILE_ONLY = NCW_XML.replace(
  /<item>(?:(?!<\/item>)[\s\S])*?<libcal:campus>(?!Bookmobile)[\s\S]*?<\/item>/g,
  "",
);

const outlet = (seq: string, name: string): Library => ({
  id: `WA0062-${seq}`,
  name,
  system: "North Central Regional Library",
  address: "1 Main St",
  city: name.replace(" Public Library", ""),
  state: "WA",
  zipCode: "98801",
  coordinates: { latitude: 47.4, longitude: -120.3 },
});

const OUTLETS = [
  outlet("003", "Bridgeport Public Library"),
  outlet("009", "Grand Coulee Public Library"),
  outlet("011", "Manson Public Library"),
  outlet("012", "Moses Lake Public Library"),
  outlet("026", "Wenatchee Public Library"),
  outlet("028", "East Wenatchee Public Library"),
];
const byId = new Map(OUTLETS.map((library) => [library.id, library]));
const RANGE = { start: new Date("2026-12-01T00:00:00"), end: new Date("2026-12-31T00:00:00") };
const FEED = `https://ncwlibraries.libcal.com/rss.php?m=month&cid=20174,20188,20166`;

function provider(fetchText: (url: string) => Promise<string>) {
  return createLibcalRssProvider({
    feeds: { WA0062: FEED },
    fetchText,
    findLibraryById: (id) => byId.get(id),
    outletCountForSystem: () => 30,
    outletsForSystem: () => OUTLETS,
  });
}

describe("calendarUrls", () => {
  test("splits a multi-calendar URL into one request per cid (dedupe, order kept)", () => {
    expect(calendarUrls("https://x.libcal.com/rss.php?m=month&cid=1,2,2, 3")).toEqual([
      "https://x.libcal.com/rss.php?m=month&cid=1",
      "https://x.libcal.com/rss.php?m=month&cid=2",
      "https://x.libcal.com/rss.php?m=month&cid=3",
    ]);
    const single = "https://x.libcal.com/rss.php?m=month&cid=8758";
    expect(calendarUrls(single)).toEqual([single]);
  });

  test("splits a one-calendar URL by campus (cam=), keeping the cid list in each request", () => {
    expect(calendarUrls("https://x.libcal.com/rss.php?m=month&cid=7,8&cam=11, 12,11")).toEqual([
      "https://x.libcal.com/rss.php?m=month&cid=7%2C8&cam=11",
      "https://x.libcal.com/rss.php?m=month&cid=7%2C8&cam=12",
    ]);
    const oneCampus = "https://x.libcal.com/rss.php?m=month&cid=7&cam=11";
    expect(calendarUrls(oneCampus)).toEqual([oneCampus]);
  });
});

describe("bestNameMatch", () => {
  test("prefers the exact or closest-length name over a longer containing name", () => {
    expect(bestNameMatch(["Wenatchee"], OUTLETS)?.id).toBe("WA0062-026");
    expect(bestNameMatch(["East Wenatchee"], OUTLETS)?.id).toBe("WA0062-028");
    expect(bestNameMatch(["Bookmobile"], OUTLETS)).toBeUndefined();
    expect(bestNameMatch(["", "  "], OUTLETS)).toBeUndefined();
  });

  test("matches whole words only: 'Lee' is not 'Leesburg'", () => {
    const libs = [{ name: "Leesburg Library" }, { name: "Lee County Library" }];
    expect(bestNameMatch(["Lee"], libs)?.name).toBe("Lee County Library");
    expect(bestNameMatch(["Lee"], [{ name: "Leesburg Library" }])).toBeUndefined();
    expect(bestNameMatch(["Clay Battelle Public Library"], [{ name: "Clay-Battelle" }])).toBeDefined();
  });

  test("names are normalized once per outlet list, not per event", () => {
    const libs = Array.from({ length: 90 }, (_, i) => ({ name: `Branch ${i} Library` }));
    const started = performance.now();
    for (let i = 0; i < 9000; i += 1) bestNameMatch([`Branch ${i % 90}`, `Branch ${i % 90}- Room`], libs);
    expect(performance.now() - started).toBeLessThan(1000);
    expect(bestNameMatch(["Branch 7"], libs)?.name).toBe("Branch 7 Library");
  });
});

describe("LibCal RSS provider on NCW's per-branch calendars", () => {
  test("Bookmobile-only calendar (the old registry cid) attributes nothing — root cause", async () => {
    const campuses = parseLibcalRss(BOOKMOBILE_ONLY).map((event) => event.campus);
    expect(campuses.length).toBe(3);
    expect(new Set(campuses)).toEqual(new Set(["Bookmobile"]));
    const events = await provider(async () => BOOKMOBILE_ONLY).getEvents(
      OUTLETS.map((library) => library.id),
      RANGE,
    );
    expect(events).toEqual([]);
  });

  test("a registry campusAlias attributes a campus no outlet name matches (label compared normalized)", async () => {
    const aliased = createLibcalRssProvider({
      feeds: { WA0062: FEED },
      fetchText: async () => BOOKMOBILE_ONLY,
      findLibraryById: (id) => byId.get(id),
      outletCountForSystem: () => 30,
      outletsForSystem: () => OUTLETS,
      campusAliases: { WA0062: { "  BOOKMOBILE ": "WA0062-003", Unused: "WA0062-999" } },
    });
    const events = await aliased.getEvents(OUTLETS.map((library) => library.id), RANGE);
    expect(events.length).toBeGreaterThan(0); // kid-relevant Bookmobile events in range
    expect(new Set(events.map((event) => event.libraryId))).toEqual(new Set(["WA0062-003"]));
    // Alias wins only for its own system's outlets; a request for another outlet gets nothing.
    expect(await aliased.getEvents(["WA0062-026"], RANGE)).toEqual([]);
  });

  test("campus + '<TOWN>- room' location attributes to the right branch", async () => {
    const fetchText = vi.fn(async () => NCW_XML);
    const events = await provider(fetchText).getEvents(
      OUTLETS.map((library) => library.id),
      RANGE,
    );
    const ids = new Set(events.map((event) => event.libraryId));
    expect(ids).toEqual(
      new Set(["WA0062-009", "WA0062-011", "WA0062-012", "WA0062-026", "WA0062-028"]),
    );
    // Empty campus, location "GRAND COULEE- Main Area" → Grand Coulee
    expect(events.some((event) => event.libraryId === "WA0062-009")).toBe(true);
    // 3 calendars requested separately, merged and deduped by event id
    expect(fetchText).toHaveBeenCalledTimes(3);
    expect(new Set(events.map((event) => event.id)).size).toBe(events.length);
  });

  test("a branch page alone gets only its own events (no 'Wenatchee' leak into East Wenatchee)", async () => {
    const together = await provider(async () => NCW_XML).getEvents(
      OUTLETS.map((library) => library.id),
      RANGE,
    );
    for (const library of OUTLETS) {
      const alone = await provider(async () => NCW_XML).getEvents([library.id], RANGE);
      const expected = together.filter((event) => event.libraryId === library.id);
      expect(alone.map((event) => event.id).sort()).toEqual(expected.map((event) => event.id).sort());
    }
  });

  test("paces calendars (≤3 in flight, pause between batches) and caps them per feed", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    let inFlight = 0;
    let peak = 0;
    const fetchText = vi.fn(async () => {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 1));
      inFlight -= 1;
      return "<rss><channel></channel></rss>";
    });
    const sleep = vi.fn(async () => {});
    const cids = Array.from({ length: MAX_CALENDARS_PER_FEED + 5 }, (_, i) => 30000 + i).join(",");
    await createLibcalRssProvider({
      feeds: { WA0062: `https://ncwlibraries.libcal.com/rss.php?m=month&cid=${cids}` },
      fetchText,
      findLibraryById: (id) => byId.get(id),
      sleep,
    }).getEvents(["WA0062-026"], RANGE);
    expect(fetchText).toHaveBeenCalledTimes(MAX_CALENDARS_PER_FEED);
    expect(peak).toBeLessThanOrEqual(3);
    expect(sleep).toHaveBeenCalledTimes(Math.ceil(MAX_CALENDARS_PER_FEED / 3) - 1);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining(`loading the first ${MAX_CALENDARS_PER_FEED}`));
    warn.mockRestore();
  });

  test("one failed calendar fails the load (no partial listing)", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const fetchText = vi.fn(async (url: string) => {
      if (url.endsWith("cid=20188")) throw new Error("Feed request failed: HTTP 503");
      return NCW_XML;
    });
    const events = await provider(fetchText).getEvents(["WA0062-012"], RANGE);
    expect(events).toEqual([]);
    expect(error).toHaveBeenCalled();
    error.mockRestore();
  });

  test("warns when a single calendar response hits LibCal's 300-item cap", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const item = (n: number) =>
      `<item><title>Storytime ${n}</title><libcal:eventid>${n}</libcal:eventid><libcal:date>2026-12-02</libcal:date><libcal:start>10:00:00</libcal:start><libcal:campus>Wenatchee</libcal:campus></item>`;
    const capped = `<rss><channel>${Array.from({ length: LIBCAL_RSS_ITEM_CAP }, (_, n) => item(n)).join("")}</channel></rss>`;
    await createLibcalRssProvider({
      feeds: { WA0062: "https://ncwlibraries.libcal.com/rss.php?m=month&cid=20188" },
      fetchText: async () => capped,
      findLibraryById: (id) => byId.get(id),
    }).getEvents(["WA0062-026"], RANGE);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("per-request cap"));
    warn.mockRestore();
  });
});
