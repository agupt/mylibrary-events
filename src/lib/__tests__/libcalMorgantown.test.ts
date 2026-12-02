import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, test } from "vitest";
import feedRegistry from "../data/feedRegistry.json";
import { createLibcalRssProvider } from "../events/libcal/rssProvider";
import type { Library } from "../types";

// Morgantown Public Library System (WV0023): LibCal moved from
// mympls.libcal.com (gone from DNS) to events.mympls.org. Trimmed live feed,
// 2026-12-01.
const XML = readFileSync(
  path.join(import.meta.dirname, "fixtures/libcalMorgantown-2026-12.xml"),
  "utf8",
);

const outlet = (seq: string, name: string): Library => ({
  id: `WV0023-${seq}`,
  name,
  system: "Morgantown Public Library",
  address: "373 Spruce St",
  city: "Morgantown",
  state: "WV",
  zipCode: "26505",
  coordinates: { latitude: 39.63, longitude: -79.95 },
});

// IMLS names, as in libraries.json
const OUTLETS = [
  outlet("002", "Morgantown Public Library"),
  outlet("003", "Clinton District"),
  outlet("004", "Cheat Area"),
  outlet("005", "Clay-Battelle"),
  outlet("006", "Arnettsville"),
];
const byId = new Map(OUTLETS.map((library) => [library.id, library]));
const RANGE = { start: new Date("2026-12-01T00:00:00"), end: new Date("2026-12-31T00:00:00") };

describe("WV0023 Morgantown on events.mympls.org", () => {
  test("the registry points at the custom-domain feed, not the dead libcal.com host", () => {
    expect(feedRegistry.WV0023).toMatchObject({
      vendor: "libcal",
      status: "active",
      url: "https://events.mympls.org/rss.php?m=month&cid=17544",
    });
  });

  test("kid events land on their branches; adult-only and 'System Wide' are dropped", async () => {
    const provider = createLibcalRssProvider({
      feeds: { WV0023: "https://events.mympls.org/rss.php?m=month&cid=17544" },
      fetchText: async () => XML,
      findLibraryById: (id) => byId.get(id),
      outletCountForSystem: () => OUTLETS.length,
      outletsForSystem: () => OUTLETS,
    });
    const events = await provider.getEvents(OUTLETS.map((library) => library.id), RANGE);
    const byOutlet = Object.fromEntries(
      OUTLETS.map((library) => [
        library.id,
        events.filter((event) => event.libraryId === library.id).map((event) => event.title),
      ]),
    );
    expect(byOutlet["WV0023-004"]).toEqual(["Wednesday Morning Storytime", "Toddler Playgroup"]);
    expect(byOutlet["WV0023-005"]).toEqual(
      expect.arrayContaining(["Pre-K Storytime"]), // "Clay Battelle Public Library" ≡ "Clay-Battelle"
    );
    expect(byOutlet["WV0023-003"]).toEqual(["Toddler Story Time", "Toddler Story Time"]);
    expect(byOutlet["WV0023-002"]).toEqual(["Tween Time: Winter Party"]);
    expect(events.map((event) => event.title)).not.toContain("Virtual Author Talk: Helen Scheuerer");
  });
});
