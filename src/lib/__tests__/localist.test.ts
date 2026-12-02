import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, test, vi } from "vitest";
import {
  createLocalistProvider,
  LOCALIST_PAGE_SIZE,
  parseLocalistResponse,
} from "../events/custom/localistProvider";
import type { Library } from "../types";

// Trimmed real response from calendar.prattlibrary.org (2026-12-02 capture).
const FIXTURE = readFileSync(path.join(__dirname, "fixtures/localistPratt-2026-12.json"), "utf8");
const BASE = "https://calendar.prattlibrary.org/api/2/events";

function outlet(id: string, name: string, zipCode: string): Library {
  return {
    id,
    name,
    system: "Enoch Pratt Free Library",
    address: "1 Main St",
    city: "Baltimore",
    state: "MD",
    zipCode,
    coordinates: { latitude: 39.29, longitude: -76.61 },
  };
}

const CENTRAL = outlet("MD0003-002", "Enoch Pratt Central", "21201");
const WASHINGTON_VILLAGE = outlet("MD0003-022", "Washington Village Branch", "21230");
const LIGHT_STREET = outlet("MD0003-023", "Light Street Branch", "21230");
const ORLEANS = outlet("MD0003-038", "Orleans Street Branch", "21230");
const OUTLETS = [CENTRAL, WASHINGTON_VILLAGE, LIGHT_STREET, ORLEANS];
const byId = new Map(OUTLETS.map((library) => [library.id, library]));

const RANGE = {
  start: new Date("2026-12-02T00:00:00"),
  end: new Date("2026-12-03T00:00:00"),
};

function provider(fetchText: (url: string) => Promise<string>, maxPages?: number) {
  return createLocalistProvider({
    feeds: { MD0003: BASE },
    fetchText,
    findLibraryById: (id) => byId.get(id),
    outletsForSystem: () => OUTLETS,
    maxPages,
  });
}

describe("parseLocalistResponse", () => {
  test("parses instances with floating wall-clock times and audience filters", () => {
    const page = parseLocalistResponse(FIXTURE);

    expect(page.rawCount).toBe(6);
    expect(page.totalPages).toBe(5);
    const storytime = page.events[0];
    expect(storytime).toMatchObject({
      id: "localist-53726622509377",
      title: "Baby & Toddler Storytime",
      startTime: "2026-12-02T10:30:00",
      endTime: "2026-12-02T10:30:00", // end: null → start
      audiences: ["Kids", "Ages birth-2"],
      locationName: "Light Street",
      zip: "21230",
    });
    expect(storytime.types).toContain("Storytime");
  });

  test("rejects a body without an events array", () => {
    expect(() => parseLocalistResponse("{}")).toThrow(/no events array/);
    expect(() => parseLocalistResponse("[]")).toThrow(/not an object/);
  });

  test("skips non-live events and instances without a start", () => {
    const body = JSON.stringify({
      events: [
        { event: { id: 1, title: "Gone", status: "canceled", event_instances: [{ event_instance: { id: 1, start: "2026-12-02T10:00:00-05:00" } }] } },
        { event: { id: 2, title: "No start", status: "live", event_instances: [] } },
      ],
      page: { total: 1 },
    });
    expect(parseLocalistResponse(body).events).toEqual([]);
  });
});

describe("createLocalistProvider", () => {
  test("maps ages range-first, drops adult/teen-only and unknown venues, attributes branches", async () => {
    const fetchText = vi.fn(async (_url: string) => FIXTURE);
    const events = await provider(fetchText).getEvents(
      OUTLETS.map((library) => library.id),
      RANGE,
    );

    const summary = events.map((event) => [event.title, event.libraryId, event.ageGroups.join(",")]);
    expect(summary).toEqual([
      // Empty location (virtual) → main outlet.
      ["4th Grade Home School Fall 2026", "MD0003-002", "school-age"],
      // Range labels win over the generic "Kids" label (no school-age added).
      ["Baby & Toddler Storytime", "MD0003-023", "baby,toddler"],
      ["Maker Mornings!", "MD0003-002", "preschool,school-age"],
    ]);
    // Adults/Seniors and Teens-only dropped; Johnston Square (no IMLS outlet,
    // no matching zip) dropped rather than pinned to the wrong branch.
    expect(events.find((event) => event.title.startsWith("Computer Basics"))).toBeUndefined();
    expect(events.filter((event) => event.title === "Baby & Toddler Storytime")).toHaveLength(1);
    expect(events[1].eventType).toBe("storytime");
    expect(fetchText).toHaveBeenCalledTimes(1); // 6 < page size → stop
    const url = new URL(fetchText.mock.calls[0][0]);
    expect(url.searchParams.get("start")).toBe("2026-12-02");
    expect(url.searchParams.get("end")).toBe("2026-12-03");
    expect(url.searchParams.get("pp")).toBe(String(LOCALIST_PAGE_SIZE));
  });

  test("returns only events for requested outlets", async () => {
    const events = await provider(async () => FIXTURE).getEvents([LIGHT_STREET.id], RANGE);
    expect(events.map((event) => event.libraryId)).toEqual(["MD0003-023"]);
  });

  test("blind-paginates until a short page and stops at the page cap", async () => {
    const full = JSON.stringify({
      events: Array.from({ length: LOCALIST_PAGE_SIZE }, (_, i) => ({
        event: {
          id: i,
          title: `Storytime ${i}`,
          status: "live",
          location_name: "",
          filters: { event_target_audience: [{ name: "Ages 3-5" }] },
          event_instances: [{ event_instance: { id: i, start: "2026-12-02T10:00:00-05:00" } }],
        },
      })),
      page: { total: 1 }, // pager lies: more pages exist
    });
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const fetchText = vi.fn(async (_url: string) => full);
    const events = await provider(fetchText, 3).getEvents([CENTRAL.id], RANGE);

    expect(fetchText).toHaveBeenCalledTimes(3);
    expect(events).toHaveLength(3 * LOCALIST_PAGE_SIZE);
    expect(errors).toHaveBeenCalledWith(expect.stringContaining("page cap 3"));
    errors.mockRestore();
  });

  test("a failed load yields no events instead of throwing", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const events = await provider(async () => {
      throw new Error("HTTP 503");
    }).getEvents([CENTRAL.id], RANGE);
    expect(events).toEqual([]);
    errors.mockRestore();
  });

  test("ignores systems without a registered feed and unknown library ids", async () => {
    const fetchText = vi.fn(async (_url: string) => FIXTURE);
    const events = await provider(fetchText).getEvents(["XX0001-002", "MD0003-999"], RANGE);
    expect(events).toEqual([]);
    expect(fetchText).not.toHaveBeenCalled();
  });
});
