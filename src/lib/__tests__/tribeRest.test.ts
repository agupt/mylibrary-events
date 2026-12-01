import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import {
  createTribeRestProvider,
  parseTribeResponse,
  outletFromCategories,
  resolveTribeOutlet,
  sameSiteNextUrl,
  tribeAgeGroups,
  type TribeRawEvent,
} from "../events/custom/tribeRestProvider";
import type { Library } from "../types";

// Trimmed real response from library.sbcounty.gov (2026-11-28 capture).
const FIXTURE = readFileSync(
  path.join(__dirname, "fixtures/tribeSbcounty-2026-11.json"),
  "utf8",
);
const BASE = "https://library.sbcounty.gov/wp-json/tribe/events/v1/events";

function outlet(id: string, name: string, zipCode: string): Library {
  return {
    id,
    name,
    system: "San Bernardino County Library",
    address: "1 Main St",
    city: "San Bernardino",
    state: "CA",
    zipCode,
    coordinates: { latitude: 34.1, longitude: -117.3 },
  };
}

const ADELANTO = outlet("CA0109-003", "Adelanto Branch Library", "92301");
const BIG_BEAR = outlet("CA0109-006", "Big Bear Lake Branch Library", "92315");
const CHINO = outlet("CA0109-008", "Chino Branch Library", "91710");
const HIGHLAND = outlet(
  "CA0109-010",
  "Highland Sam J. Racadio Library And Environmental Learning C",
  "92346",
);
const HESPERIA = outlet("CA0109-013", "Hesperia Branch Library", "92345");
const MENTONE = outlet("CA0109-018", "Mentone Senior Center And Library", "92359");
const RUNNING_SPRINGS = outlet("CA0109-023", "Running Springs Branch Library", "92382");
const CHINO_HILLS = outlet("CA0109-032", "Chino Hills", "91709");
const PHELAN = outlet("CA0109-037", "Phelan Memorial Library", "92371");
const CREST = outlet("CA0109-009", "Crestline Branch Library", "92325");
const FONTANA_LEWIS = outlet("CA0109-011", "Fontana Lewis Library And Technology Center", "92335");
const KAISER = outlet("CA0109-034", "Kaiser Branch Library", "92335");

const OUTLETS = [
  ADELANTO,
  BIG_BEAR,
  CHINO,
  CREST,
  HIGHLAND,
  HESPERIA,
  MENTONE,
  RUNNING_SPRINGS,
  CHINO_HILLS,
  PHELAN,
];
const byId = new Map(OUTLETS.map((library) => [library.id, library]));

const RANGE = {
  start: new Date("2026-11-28T00:00:00"),
  end: new Date("2026-12-12T00:00:00"),
};

function apiEvent(overrides: Record<string, unknown>): Record<string, unknown> {
  return {
    id: 1,
    title: "Storytime",
    description: "",
    start_date: "2026-12-02 10:00:00",
    end_date: "2026-12-02 10:30:00",
    utc_start_date: "2026-12-02 18:00:00",
    utc_end_date: "2026-12-02 18:30:00",
    timezone: "America/Los_Angeles",
    all_day: false,
    categories: [{ name: "Library Beginners (0-5 years)" }],
    tags: [],
    venue: { venue: "Chino Branch Library", zip: "91710" },
    ...overrides,
  };
}

function page(events: Record<string, unknown>[], extra: Record<string, unknown> = {}): string {
  return JSON.stringify({ events, total: events.length, total_pages: 1, ...extra });
}

function provider(fetchText: (url: string) => Promise<string>, maxPages?: number) {
  return createTribeRestProvider({
    feeds: { CA0109: BASE },
    fetchText,
    findLibraryById: (id) => byId.get(id),
    outletsForSystem: () => OUTLETS,
    maxPages,
  });
}

function raw(overrides: Partial<TribeRawEvent>): TribeRawEvent {
  return {
    id: "tribe-1",
    title: "Program",
    startTime: "2026-12-02T10:00:00",
    endTime: "2026-12-02T11:00:00",
    description: "",
    categories: [],
    tags: [],
    venueName: "",
    venueZip: "",
    isAllDay: false,
    ...overrides,
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("parseTribeResponse", () => {
  test("parses the real fixture: wall-clock times, decoded venue, labels, next url", () => {
    const parsed = parseTribeResponse(FIXTURE);
    expect(parsed.events).toHaveLength(10);
    expect(parsed.nextUrl).toBeNull();
    const highland = parsed.events.find((event) => event.id === "tribe-10021628");
    expect(highland).toMatchObject({
      title: "December Book and Craft",
      startTime: "2026-12-01T11:00:00",
      categories: ["Library Beginners (0-5 years)"],
      venueName: "Highland Sam J. Racadio Library & Environmental Learning Center",
      venueZip: "92346",
      isAllDay: false,
    });
  });

  test("projects utc_start_date through the timezone only when start_date is missing", () => {
    const parsed = parseTribeResponse(
      page([apiEvent({ start_date: undefined, end_date: undefined })]),
    );
    // 18:00 UTC in December is 10:00 Pacific (PST, UTC-8) — never 18:00 local.
    expect(parsed.events[0].startTime).toBe("2026-12-02T10:00:00");
    expect(parsed.events[0].endTime).toBe("2026-12-02T10:30:00");
  });

  test("skips hidden and timeless events, tolerates an empty-array venue", () => {
    const parsed = parseTribeResponse(
      page([
        apiEvent({ id: 1, hide_from_listings: true }),
        apiEvent({ id: 2, start_date: "", utc_start_date: "" }),
        apiEvent({ id: 3, venue: [], title: "Lego &amp; Friends", description: "<p>Build&nbsp;it</p>" }),
      ]),
    );
    expect(parsed.events.map((event) => event.id)).toEqual(["tribe-3"]);
    expect(parsed.events[0]).toMatchObject({
      title: "Lego & Friends",
      description: "Build it",
      venueName: "",
      venueZip: "",
    });
  });

  test("decodes numeric WordPress entities in titles (decimal, hex, padded)", () => {
    const parsed = parseTribeResponse(
      page([
        apiEvent({ id: 1, title: "Tween &#038; Teen Writing Club" }),
        apiEvent({ id: 2, title: "Science &#8220;Exploring&#8221; &#x2019;26" }),
        apiEvent({ id: 3, title: "Bad &#99999999; entity" }),
      ]),
    );
    expect(parsed.events.map((event) => event.title)).toEqual([
      "Tween & Teen Writing Club",
      "Science “Exploring” ’26",
      "Bad &#99999999; entity",
    ]);
  });

  test("throws on a payload without an events array (e.g. a WP error object)", () => {
    expect(() => parseTribeResponse(JSON.stringify({ code: "rest_no_route" }))).toThrow(
      /no events array/,
    );
    expect(() => parseTribeResponse("[]")).toThrow(/not an object/);
  });
});

describe("tribeAgeGroups", () => {
  test("numeric-range categories are authoritative", () => {
    expect(tribeAgeGroups(raw({ categories: ["Library Beginners (0-5 years)"] }))).toEqual([
      "baby",
      "preschool",
      "toddler",
    ]);
    expect(tribeAgeGroups(raw({ categories: ["Kids Zone (6-11 years)"] }))).toEqual([
      "school-age",
    ]);
    expect(tribeAgeGroups(raw({ categories: ["Families (all ages)"] }))).toEqual(["all-ages"]);
  });

  test("adult/senior/teen-only labels drop the event even if the title sounds kid-ish", () => {
    expect(
      tribeAgeGroups(raw({ title: "Kids craft for grandparents", categories: ["Seniors (65+)"] })),
    ).toBeNull();
    expect(tribeAgeGroups(raw({ categories: ["Adults (18+)"] }))).toBeNull();
    expect(tribeAgeGroups(raw({ categories: ["Teens (12-17 years)"] }))).toBeNull();
    expect(tribeAgeGroups(raw({ title: "Game night", categories: ["18+"] }))).toBeNull();
    expect(tribeAgeGroups(raw({ title: "Game night", categories: ["(65+)"] }))).toBeNull();
  });

  test("a kid label alongside an adult label keeps the kid groups", () => {
    expect(
      tribeAgeGroups(raw({ categories: ["Adults (18+)", "Families (all ages)"] })),
    ).toEqual(["all-ages"]);
  });

  test("no or purely topical categories fall back to text inference", () => {
    expect(tribeAgeGroups(raw({ title: "Toddler Storytime" }))).toEqual(["toddler"]);
    expect(tribeAgeGroups(raw({ title: "Book Sale", categories: ["Fundraiser"] }))).toEqual([
      "all-ages",
    ]);
    expect(tribeAgeGroups(raw({ title: "Adult Book Club", categories: ["Book Clubs"] }))).toBeNull();
  });
});

describe("resolveTribeOutlet", () => {
  test("a unique zip wins; a shared zip is disambiguated by name", () => {
    const outlets = [CHINO, FONTANA_LEWIS, KAISER];
    expect(resolveTribeOutlet({ venueName: "Anything", venueZip: "91710" }, outlets)).toBe(CHINO);
    expect(
      resolveTribeOutlet({ venueName: "Kaiser Branch Library", venueZip: "92335" }, outlets),
    ).toBe(KAISER);
    expect(
      resolveTribeOutlet({ venueName: "Community Park", venueZip: "92335" }, outlets),
    ).toBe(FONTANA_LEWIS);
    expect(resolveTribeOutlet({ venueName: "", venueZip: "92335" }, outlets)).toBe(FONTANA_LEWIS);
  });

  test("falls back to name, and returns undefined for an off-site venue", () => {
    expect(resolveTribeOutlet({ venueName: "Chino Branch Library", venueZip: "" }, OUTLETS)).toBe(
      CHINO,
    );
    expect(
      resolveTribeOutlet({ venueName: "Lake Gregory Regional Park", venueZip: "92399" }, OUTLETS),
    ).toBeUndefined();
  });

  test("a venue named only by its town pins the single outlet in that city", () => {
    // Real shapes (2026-12-01): Putnam County TN venue "Cookeville"; Preble
    // County OH venue "Eaton", where three outlets share the city.
    const putnam = { ...outlet("TN0108-002", "Putnam County Library", "38501"), city: "Cookeville" };
    const algood = { ...outlet("TN0108-003", "Algood Branch Library", "38506"), city: "Algood" };
    const eatonBranch = { ...outlet("OH0075-003", "Brooke-Gould Memorial Branch", "45320"), city: "Eaton" };
    const eatonAdmin = { ...outlet("OH0075-011", "Preble County Administrative Branch", "45320"), city: "Eaton" };

    expect(resolveTribeOutlet({ venueName: "Cookeville ", venueZip: "" }, [putnam, algood])).toBe(
      putnam,
    );
    expect(
      resolveTribeOutlet({ venueName: "Eaton", venueZip: "" }, [eatonBranch, eatonAdmin]),
    ).toBeUndefined();
  });
});

describe("outletFromCategories", () => {
  // Real shape (Riverside Regional MO, 2026-12-01): no venues; branch towns
  // ride along with audience categories.
  const jackson = { ...outlet("MO0128-001", "Riverside Regional Library", "63755"), city: "Jackson" };
  const perryville = { ...outlet("MO0128-006", "Perryville Branch", "63775"), city: "Perryville" };
  const scottCity = { ...outlet("MO0128-007", "Scott City Branch", "63780"), city: "Scott City" };
  const outlets = [jackson, perryville, scottCity];

  test("a category naming one outlet's town or full name pins it", () => {
    expect(outletFromCategories(["Kids", "Perryville"], outlets)).toBe(perryville);
    expect(outletFromCategories(["Families", "scott city"], outlets)).toBe(scottCity);
    expect(outletFromCategories(["Scott City Branch"], outlets)).toBe(scottCity);
  });

  test("no branch category, or several different branches, pins nothing", () => {
    expect(outletFromCategories(["Kids", "Families"], outlets)).toBeUndefined();
    expect(outletFromCategories(["Jackson", "Perryville"], outlets)).toBeUndefined();
    expect(outletFromCategories([], outlets)).toBeUndefined();
  });

  test("venue-less events go to the category's branch, or are dropped if it is unrequested", async () => {
    const fetchText = vi.fn(async () =>
      page([
        apiEvent({ id: 1, venue: [], categories: [{ name: "Kids" }, { name: "Perryville" }] }),
        apiEvent({ id: 2, venue: [], categories: [{ name: "Kids" }, { name: "Scott City" }] }),
        apiEvent({ id: 3, venue: [], categories: [{ name: "Kids" }] }),
      ]),
    );
    const events = await createTribeRestProvider({
      feeds: { MO0128: BASE },
      fetchText,
      findLibraryById: (id) => outlets.find((candidate) => candidate.id === id),
      outletsForSystem: () => outlets,
    }).getEvents([jackson.id, perryville.id], RANGE);

    expect(events.map((event) => [event.id, event.libraryId])).toEqual([
      ["tribe-1", perryville.id],
      ["tribe-3", jackson.id],
    ]);
  });
});

describe("createTribeRestProvider", () => {
  test("serves kid events from the real fixture attributed by venue; drops adult + senior", async () => {
    const fetchText = vi.fn(async () => FIXTURE);
    const events = await provider(fetchText).getEvents(
      OUTLETS.map((library) => library.id),
      RANGE,
    );

    expect(events.map((event) => [event.title, event.libraryId])).toEqual([
      ["Friends of the Library Book Sale", RUNNING_SPRINGS.id],
      ["Friends of the Library Book Sale", HESPERIA.id],
      ["Storytime", CHINO.id],
      ["Mini Movers", CHINO_HILLS.id],
      ["December Book and Craft", HIGHLAND.id],
      ["Craft Corner", BIG_BEAR.id],
    ]);
    const storytime = events.find((event) => event.title === "Storytime");
    expect(storytime).toMatchObject({
      startTime: "2026-11-30T11:00:00",
      eventType: "storytime",
      ageGroups: ["school-age"],
    });
  });

  test("builds the windowed first-page URL and follows same-origin next_rest_url", async () => {
    const next = `${BASE}/?per_page=50&page=2`;
    const fetchText = vi.fn(async (url: string) =>
      url.includes("page=2")
        ? page([apiEvent({ id: 2, title: "Baby Rhyme Time" })])
        : page([apiEvent({ id: 1 })], { next_rest_url: next, total: 2 }),
    );
    const events = await provider(fetchText).getEvents([CHINO.id], RANGE);

    expect(fetchText).toHaveBeenCalledTimes(2);
    const first = new URL(fetchText.mock.calls[0][0] as string);
    expect(first.searchParams.get("per_page")).toBe("50");
    expect(first.searchParams.get("start_date")).toBe("2026-11-28");
    expect(first.searchParams.get("end_date")).toBe("2026-12-12 23:59:59");
    expect(fetchText.mock.calls[1][0]).toBe(next);
    expect(events.map((event) => event.id)).toEqual(["tribe-1", "tribe-2"]);
  });

  test("stops at the page cap and logs it instead of trusting the pager", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    let n = 0;
    const fetchText = vi.fn(async () => {
      n += 1;
      return page([apiEvent({ id: n })], { next_rest_url: `${BASE}?page=${n + 1}`, total: 99 });
    });
    const events = await provider(fetchText, 3).getEvents([CHINO.id], RANGE);

    expect(fetchText).toHaveBeenCalledTimes(3);
    expect(events).toHaveLength(3);
    expect(error).toHaveBeenCalledWith(expect.stringMatching(/page cap 3 hit.*3 of 99/));
  });

  test("refuses a cross-origin next_rest_url and warns on a short count", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const fetchText = vi.fn(async () =>
      page([apiEvent({ id: 1 })], { next_rest_url: "https://evil.example/next", total: 5 }),
    );
    const events = await provider(fetchText).getEvents([CHINO.id], RANGE);

    expect(fetchText).toHaveBeenCalledTimes(1);
    expect(events).toHaveLength(1);
    expect(error).toHaveBeenCalledWith(expect.stringMatching(/cross-origin/));
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/reported 5 events, parsed 1/));
  });

  test("replays a www/apex or http next_rest_url onto the registered origin", async () => {
    // Real shape (pplc.us 2026-12-01): registered on www., WordPress home is the apex.
    const wwwBase = "https://www.pplc.us/wp-json/tribe/events/v1/events";
    const fetchText = vi.fn(async (url: string) =>
      url.includes("page=2")
        ? page([apiEvent({ id: 2 })])
        : page([apiEvent({ id: 1 })], {
            next_rest_url:
              "http://pplc.us/wp-json/tribe/events/v1/events/?per_page=50&page=2",
            total: 2,
          }),
    );
    const events = await createTribeRestProvider({
      feeds: { CA0109: wwwBase },
      fetchText,
      findLibraryById: (id) => byId.get(id),
      outletsForSystem: () => OUTLETS,
    }).getEvents([CHINO.id], RANGE);

    expect(fetchText.mock.calls[1][0]).toBe(
      "https://www.pplc.us/wp-json/tribe/events/v1/events/?per_page=50&page=2",
    );
    expect(events).toHaveLength(2);
  });

  test("sameSiteNextUrl refuses look-alike hosts", () => {
    expect(sameSiteNextUrl("https://pplc.us.evil.example/x", "https://www.pplc.us/y")).toBeNull();
    expect(sameSiteNextUrl("https://sub.pplc.us/x", "https://www.pplc.us/y")).toBeNull();
    expect(sameSiteNextUrl("https://WWW.PPLC.US/x?a=1", "https://pplc.us/y")).toBe(
      "https://pplc.us/x?a=1",
    );
  });

  test("honors a per_page carried on the registry URL", async () => {
    const fetchText = vi.fn(async () => page([apiEvent({ id: 1 })]));
    await createTribeRestProvider({
      feeds: { CA0109: `${BASE}?per_page=20` },
      fetchText,
      findLibraryById: (id) => byId.get(id),
      outletsForSystem: () => OUTLETS,
    }).getEvents([CHINO.id], RANGE);

    const first = new URL(fetchText.mock.calls[0][0] as string);
    expect(first.searchParams.get("per_page")).toBe("20");
    expect(first.searchParams.get("start_date")).toBe("2026-11-28");
  });

  test("stops on an empty page even if a next url is present", async () => {
    const fetchText = vi.fn(async () => page([], { next_rest_url: `${BASE}?page=2` }));
    const events = await provider(fetchText).getEvents([CHINO.id], RANGE);
    expect(fetchText).toHaveBeenCalledTimes(1);
    expect(events).toEqual([]);
  });

  test("a failed page fails the load (no truncated cache) and yields []", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const fetchText = vi.fn(async (url: string) => {
      if (url.includes("page=2")) throw new Error("HTTP 403");
      return page([apiEvent({ id: 1 })], { next_rest_url: `${BASE}?page=2` });
    });
    const events = await provider(fetchText).getEvents([CHINO.id], RANGE);
    expect(events).toEqual([]);
    expect(error).toHaveBeenCalledWith(
      expect.stringMatching(/failed to load/),
      expect.any(Error),
    );
  });

  test("drops cancelled, out-of-window, unrequested-branch and off-site events; venue-less → main outlet", async () => {
    const fetchText = vi.fn(async () =>
      page([
        apiEvent({ id: 1, title: "CANCELLED Storytime" }),
        apiEvent({ id: 2, start_date: "2026-12-20 10:00:00" }),
        apiEvent({ id: 3, venue: { venue: "Hesperia Branch Library", zip: "92345" } }),
        apiEvent({ id: 4, venue: { venue: "Lake Gregory Regional Park", zip: "92399" } }),
        apiEvent({ id: 5, venue: [], all_day: true, start_date: "2026-12-03 00:00:00" }),
      ]),
    );
    const events = await provider(fetchText).getEvents([CHINO.id, ADELANTO.id], RANGE);

    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      id: "tribe-5",
      libraryId: ADELANTO.id,
      isAllDay: true,
    });
  });

  test("ignores unknown libraries and systems without a feed", async () => {
    const fetchText = vi.fn(async () => FIXTURE);
    const events = await provider(fetchText).getEvents(["XX0000-001", "CA9999-002"], RANGE);
    expect(events).toEqual([]);
    expect(fetchText).not.toHaveBeenCalled();
  });
});
