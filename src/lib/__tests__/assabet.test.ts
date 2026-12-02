import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, test, vi } from "vitest";
import {
  assabetDateTime,
  createAssabetProvider,
  parseAssabetExml,
} from "../events/custom/assabetProvider";
import type { Library } from "../types";

// Trimmed real export from somervillepubliclibrary.assabetinteractive.com
// (2026-12-02 capture).
const FIXTURE = readFileSync(path.join(__dirname, "fixtures/assabetSomerville-2026-12.exml"), "utf8");
const FEED = "https://somervillepubliclibrary.assabetinteractive.com/calendar/upcoming-events.exml";

function outlet(id: string, name: string, zipCode: string): Library {
  return {
    id,
    name,
    system: "Somerville Public Library",
    address: "1 Main St",
    city: "Somerville",
    state: "MA",
    zipCode,
    coordinates: { latitude: 42.39, longitude: -71.1 },
  };
}

const MAIN = outlet("MA0271-002", "Somerville Public Library", "02143");
const EAST = outlet("MA0271-003", "East Branch Library", "02145");
const WEST = outlet("MA0271-004", "West Branch Library", "02144");
const OUTLETS = [MAIN, EAST, WEST];
const byId = new Map(OUTLETS.map((library) => [library.id, library]));

const RANGE = {
  start: new Date("2026-12-01T00:00:00"),
  end: new Date("2026-12-31T00:00:00"),
};

function provider(fetchText: (url: string) => Promise<string>, outlets: Library[] = OUTLETS) {
  return createAssabetProvider({
    feeds: { MA0271: FEED },
    fetchText,
    findLibraryById: (id) => byId.get(id),
    outletsForSystem: () => outlets,
  });
}

describe("assabetDateTime", () => {
  test("converts 12-hour times to floating ISO", () => {
    expect(assabetDateTime("2026/12/02", "11:00 AM")).toBe("2026-12-02T11:00:00");
    expect(assabetDateTime("2026/12/02", "12:15 PM")).toBe("2026-12-02T12:15:00");
    expect(assabetDateTime("2026/12/02", "12:30 AM")).toBe("2026-12-02T00:30:00");
    expect(assabetDateTime("2026/12/02", "5:30 PM")).toBe("2026-12-02T17:30:00");
  });

  test("falls back to midnight without a time and rejects bad dates", () => {
    expect(assabetDateTime("2026/12/02", "")).toBe("2026-12-02T00:00:00");
    expect(assabetDateTime("December 2", "9:00 AM")).toBeNull();
  });
});

describe("parseAssabetExml", () => {
  test("parses items with branch name, zip and labels", () => {
    const events = parseAssabetExml(FIXTURE);

    expect(events).toHaveLength(5);
    expect(events[0]).toMatchObject({
      id: "assabet-east-branch-storytime-94-2026-12-02T11:00:00",
      title: "East Branch Storytime",
      startTime: "2026-12-02T11:00:00",
      endTime: "2026-12-02T11:45:00",
      labels: ["Children", "Storytimes"],
      venueName: "East Branch",
      venueZip: "02145",
      isAllDay: false,
    });
  });

  test("handles a single item, an empty calendar and a non-EXML body", () => {
    const one = `<?xml version="1.0"?><event><item><title>Lapsit</title><date1>2026/12/03</date1><time>10:00 AM</time></item></event>`;
    expect(parseAssabetExml(one).map((event) => event.title)).toEqual(["Lapsit"]);
    expect(parseAssabetExml(`<?xml version="1.0"?><event></event>`)).toEqual([]);
    expect(() => parseAssabetExml("<html><body>Not found</body></html>")).toThrow(/no <event> root/);
  });
});

describe("createAssabetProvider", () => {
  test("keeps kid events, drops adult/teen-only, attributes by name then zip", async () => {
    const events = await provider(async () => FIXTURE).getEvents(
      OUTLETS.map((library) => library.id),
      RANGE,
    );

    expect(events.map((event) => [event.title, event.libraryId, event.ageGroups.join(",")])).toEqual([
      ["East Branch Storytime", "MA0271-003", "school-age"],
      // "Central Library" ≠ IMLS name → main-library label → main outlet.
      ["Free Choice CRAFTernoon at Central", "MA0271-002", "school-age"],
      ["Half Day Wednesday at West: Bingo!", "MA0271-004", "school-age"],
    ]);
    expect(events[0].eventType).toBe("storytime");
  });

  test("a single-outlet system owns every event regardless of venue label", async () => {
    const events = await provider(async () => FIXTURE, [MAIN]).getEvents([MAIN.id], RANGE);
    expect(new Set(events.map((event) => event.libraryId))).toEqual(new Set([MAIN.id]));
    expect(events).toHaveLength(3);
  });

  test("a failed load yields no events instead of throwing", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const events = await provider(async () => {
      throw new Error("HTTP 404");
    }).getEvents([MAIN.id], RANGE);
    expect(events).toEqual([]);
    errors.mockRestore();
  });
});
